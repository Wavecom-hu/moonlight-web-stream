use std::{future::pending, time::Duration};

use moonlight_common::{
    tokio::MoonlightStream,
    types::control::{
        CompactKeyStates, KeyCode, KeyFlags, KeyModifiers,
        packet::{
            ControlPacket, ControlPacketConfig, MULTI_CONTROLLER_MAGIC_GEN5, PacketDirection,
            RawControlPacketType, SS_CONTROLLER_ARRIVAL_MAGIC, SS_CONTROLLER_BATTERY_MAGIC,
            SS_CONTROLLER_MOTION_MAGIC, SS_CONTROLLER_TOUCH_MAGIC,
        },
    },
};
use tokio::time::{Instant, sleep_until};
use tracing::dispatcher::{self, Dispatch};

// chiaki-ng v1.10.1, gui/src/settings.cpp, Settings::GetControllerMapping.
const GAME_KEYS: [KeyCode; 26] = [
    KeyCode::VK_RETURN,
    KeyCode::VK_BACK,
    KeyCode::VK_OEM_5, // Backslash
    KeyCode::VK_KEY_C,
    KeyCode::VK_LEFT,
    KeyCode::VK_RIGHT,
    KeyCode::VK_UP,
    KeyCode::VK_DOWN,
    KeyCode::VK_KEY_2,
    KeyCode::VK_KEY_3,
    KeyCode::VK_KEY_5,
    KeyCode::VK_KEY_6,
    KeyCode::VK_KEY_O,
    KeyCode::VK_KEY_F,
    KeyCode::VK_KEY_T,
    KeyCode::VK_ESCAPE,
    KeyCode::VK_KEY_1,
    KeyCode::VK_KEY_4,
    KeyCode::VK_OEM_6, // ]
    KeyCode::VK_OEM_4, // [
    KeyCode::VK_INSERT,
    KeyCode::VK_DELETE,
    KeyCode::VK_OEM_PLUS, // Equal
    KeyCode::VK_OEM_MINUS,
    KeyCode::VK_PRIOR, // PageUp
    KeyCode::VK_NEXT,  // PageDown
];

// Only pass complete, fixed-size client frames to the Moonlight decoder.
pub(super) fn decode(config: &ControlPacketConfig, bytes: &[u8]) -> Option<ControlPacket> {
    let [a, b, lo, hi, body @ ..] = bytes else {
        return None;
    };
    let ty = RawControlPacketType(u16::from_le_bytes([*a, *b]));
    if body.len() != usize::from(u16::from_le_bytes([*lo, *hi])) {
        return None;
    }
    if ty == config.input_data {
        let (size, input) = body.split_first_chunk::<4>()?;
        let magic = u32::from_le_bytes(*input.first_chunk()?);
        if u32::from_be_bytes(*size) as usize != input.len()
            || !matches!(
                (magic, input.len()),
                (SS_CONTROLLER_ARRIVAL_MAGIC, 12)
                    | (MULTI_CONTROLLER_MAGIC_GEN5, 30)
                    | (SS_CONTROLLER_MOTION_MAGIC, 20)
                    | (SS_CONTROLLER_TOUCH_MAGIC, 24)
                    | (SS_CONTROLLER_BATTERY_MAGIC, 8)
            )
        {
            return None;
        }
    } else if !((Some(ty) == config.web_state && body.len() == 34)
        || (ty == config.request_idr && body.len() == 2))
    {
        return None;
    }

    // The dependency logs individual malformed packets, including client data.
    dispatcher::with_default(&Dispatch::none(), || {
        ControlPacket::deserialize(PacketDirection::ServerBound, config, bytes)
    })
}

#[derive(Default)]
pub(super) struct InputFilter {
    sequence: Option<u16>,
    pressed: CompactKeyStates,
    pending_up: CompactKeyStates,
    release_at: Option<Instant>,
}

impl InputFilter {
    pub(super) fn relay(&mut self, stream: &mut MoonlightStream, packet: ControlPacket) {
        self.filter(packet, |packet| stream.send_raw(packet).is_ok());
    }

    fn filter(&mut self, packet: ControlPacket, mut send: impl FnMut(ControlPacket) -> bool) {
        match packet {
            ControlPacket::WebState {
                sequence_number,
                keys,
            } => {
                // The first sequence may be zero. Ignore duplicates and late frames across wrap.
                if let Some(last) = self.sequence
                    && !matches!(sequence_number.wrapping_sub(last), 1..=0x7fff)
                {
                    return;
                }
                self.sequence = Some(sequence_number);
                self.update_keys(keys, send);
            }
            ControlPacket::ControllerArrival {
                controller_number: 0..=15,
                ..
            }
            | ControlPacket::ControllerState {
                controller_number: 0..=15,
                ..
            }
            | ControlPacket::ControllerMotion {
                controller_number: 0..=15,
                ..
            }
            | ControlPacket::ControllerTouch {
                controller_number: 0..=15,
                ..
            }
            | ControlPacket::ControllerBattery {
                controller_number: 0..=15,
                ..
            }
            | ControlPacket::RequestIdr => {
                send(packet);
            }
            _ => {}
        }
    }

    fn update_keys(&mut self, keys: CompactKeyStates, mut send: impl FnMut(ControlPacket) -> bool) {
        for key_code in GAME_KEYS {
            let action = keys.is_pressed(key_code).expect("compact game key");
            if self.pressed.is_pressed(key_code) == Some(action) {
                continue;
            }
            if send(ControlPacket::Keyboard {
                action,
                key_code,
                flags: KeyFlags::empty(),
                modifiers: KeyModifiers::empty(),
                zero: 0,
            }) {
                self.pressed.set_pressed(key_code, action);
            }
        }
        self.pending_up = self.pressed & !keys;
        self.release_at = (self.pressed != CompactKeyStates::default())
            .then(|| Instant::now() + Duration::from_secs(2));
    }

    // WebSocket only sends changes, so a failed release may have no next snapshot.
    pub(super) fn retry_releases(&mut self, stream: &mut MoonlightStream) {
        if self.pending_up != CompactKeyStates::default() {
            self.update_keys(self.pressed & !self.pending_up, |packet| {
                stream.send_raw(packet).is_ok()
            });
        }
    }

    // Only WebRTC refreshes WebState every frame, on an unreliable data channel.
    pub(super) async fn webrtc_timeout(&self) {
        match self.release_at {
            Some(deadline) => sleep_until(deadline).await,
            None => pending().await,
        }
    }

    pub(super) fn release(&mut self, stream: &mut MoonlightStream) {
        self.update_keys(CompactKeyStates::default(), |packet| {
            stream.send_raw(packet).is_ok()
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::stream::create_control_packet_config;
    use moonlight_common::types::control::{
        ActiveGamepads, BatteryState, ControllerButtons, ControllerCapabilities, ControllerType,
        KeyAction, MotionType, TouchEventType,
    };

    fn state(sequence_number: u16, held: &[KeyCode]) -> ControlPacket {
        let mut keys = CompactKeyStates::default();
        for &key in held {
            keys.set_pressed(key, KeyAction::Down).expect("key in range");
        }
        ControlPacket::WebState {
            sequence_number,
            keys,
        }
    }

    fn filtered(input: &mut InputFilter, packet: ControlPacket) -> Vec<ControlPacket> {
        let mut sent = Vec::new();
        input.filter(packet, |packet| {
            sent.push(packet);
            true
        });
        sent
    }

    #[test]
    fn only_game_keys_from_the_entire_bitmap_with_no_modifiers() {
        let mut input = InputFilter::default();
        let all = ControlPacket::WebState {
            sequence_number: 0,
            keys: CompactKeyStates::from([0xff; 32]),
        };
        let mut codes = Vec::new();
        for packet in filtered(&mut input, all) {
            let ControlPacket::Keyboard {
                action,
                key_code,
                flags,
                modifiers,
                zero,
            } = packet
            else {
                panic!("unexpected packet");
            };
            assert_eq!(action, KeyAction::Down);
            assert!(flags.is_empty() && modifiers.is_empty() && zero == 0);
            codes.push(key_code.0);
        }
        codes.sort_unstable();
        assert_eq!(
            codes,
            [
                0x08, 0x0d, 0x1b, 0x21, 0x22, 0x25, 0x26, 0x27, 0x28, 0x2d, 0x2e, 0x31, 0x32, 0x33,
                0x34, 0x35, 0x36, 0x43, 0x46, 0x4f, 0x54, 0xbb, 0xbd, 0xdb, 0xdc, 0xdd,
            ]
        );
    }

    #[test]
    fn releases_follow_sent_keys_across_sequence_wrap_and_send_failure() {
        let mut input = InputFilter::default();
        let ctrl = KeyCode::VK_LCONTROL;
        let o = KeyCode::VK_KEY_O;
        let pressed = state(65534, &[ctrl, o]);
        let down = filtered(&mut input, pressed.clone());
        assert_eq!(down.len(), 1);
        assert!(filtered(&mut input, state(65534, &[])).is_empty());
        assert!(filtered(&mut input, state(1, &[o])).is_empty());
        input.filter(state(2, &[ctrl]), |_| false);
        assert_eq!(input.pending_up.is_pressed(o), Some(KeyAction::Down));
        let up = filtered(&mut input, state(3, &[ctrl]));
        assert_eq!(
            up,
            [ControlPacket::Keyboard {
                action: KeyAction::Up,
                key_code: o,
                flags: KeyFlags::empty(),
                modifiers: KeyModifiers::empty(),
                zero: 0,
            }]
        );
        assert_eq!(input.pending_up, CompactKeyStates::default());
        assert!(filtered(&mut input, pressed).is_empty());
        assert!(filtered(&mut input, state(4, &[])).is_empty());
        assert!(input.release_at.is_none());
    }

    #[test]
    fn drops_raw_input_and_unneeded_control_packets() {
        let config = create_control_packet_config();
        let mut input = InputFilter::default();
        for packet in [
            ControlPacket::Keyboard {
                action: KeyAction::Down,
                key_code: KeyCode::VK_KEY_O,
                flags: KeyFlags::empty(),
                modifiers: KeyModifiers::CTRL,
                zero: 0,
            },
            ControlPacket::text("text").expect("short text"),
            ControlPacket::MouseMoveRelative {
                delta_x: 1,
                delta_y: 1,
            },
            ControlPacket::StartB,
        ] {
            let mut bytes = [0; ControlPacket::MAX_SIZE];
            let len = packet.serialize(&config, &mut bytes).expect("client frame");
            assert!(decode(&config, &bytes[..len]).is_none());
            assert!(filtered(&mut input, packet).is_empty());
        }
    }

    #[test]
    fn client_frames_round_trip_through_both_checks() {
        let config = create_control_packet_config();
        let mut input = InputFilter::default();
        for packet in [
            ControlPacket::RequestIdr,
            ControlPacket::ControllerArrival {
                controller_number: 0,
                ty: ControllerType::Unknown,
                capabilities: ControllerCapabilities::empty(),
                supported_buttons: ControllerButtons::A,
            },
            ControlPacket::controller_state(
                ActiveGamepads::empty(),
                0,
                ControllerButtons::empty(),
                0.,
                0.,
                0.,
                0.,
                0.,
                0.,
            ),
            ControlPacket::ControllerMotion {
                controller_number: 0,
                motion_type: MotionType::Gyroscope,
                reserved: [0; 2],
                x: 1.,
                y: 0.,
                z: 0.,
            },
            ControlPacket::ControllerTouch {
                controller_number: 0,
                event_type: TouchEventType::Down,
                zero: 0,
                touchpad_index: 0,
                pointer_id: 1,
                x: 0.5,
                y: 0.5,
                pressure: 1.,
            },
            ControlPacket::ControllerBattery {
                controller_number: 0,
                battery_state: BatteryState::Full,
                battery_percentage: 100,
                reserved: 0,
            },
            state(0, &[KeyCode::VK_RETURN]),
        ] {
            let mut bytes = [0; ControlPacket::MAX_SIZE];
            let len = packet.serialize(&config, &mut bytes).expect("client frame");
            assert!(decode(&config, &bytes[..len - 1]).is_none());
            let decoded = decode(&config, &bytes[..len]).expect("valid frame");
            assert_eq!(decoded, packet);
            let sent = filtered(&mut input, decoded);
            if matches!(packet, ControlPacket::WebState { .. }) {
                assert!(matches!(sent.as_slice(), [ControlPacket::Keyboard { .. }]));
            } else {
                assert_eq!(sent, [packet]);
            }
        }
    }
}
