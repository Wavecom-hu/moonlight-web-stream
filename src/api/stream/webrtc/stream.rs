use std::{future::pending, sync::Arc, time::Duration};

use moonlight_common::{
    proto::stream::{
        audio::stream::AudioStreamEvent, control::stream::ControlStreamEvent,
        video::stream::VideoStreamEvent,
    },
    tokio::{MoonlightStream, MoonlightStreamEvent},
    types::control::packet::ControlPacket,
};
use tokio::{select, sync::mpsc};
use tracing::{debug, info, warn};
use webrtc::{
    data_channel::DataChannel,
    media_stream::track_remote::TrackRemote,
    peer_connection::{PeerConnection, RTCPeerConnectionState},
};

use crate::api::stream::input::InputFilter;
use crate::{
    api::stream::webrtc::{
        WebRtcHandler,
        audio::AudioChannel,
        control::{ControlChannel, ControlChannelEvent},
        microphone::{MicChannel, MicChannelEvent},
        video::{VideoChannel, VideoChannelEvent},
    },
    app::AppError,
};

pub async fn webrtc_loop(
    mut stream: MoonlightStream,
    _peer: &dyn PeerConnection,
    mut audio_channel: AudioChannel,
    mut video_channel: VideoChannel,
    mut control_channel: ControlChannel,
    mut mic_channel: Option<MicChannel>,
    mut on_data_channel: mpsc::UnboundedReceiver<Arc<dyn DataChannel>>,
    mut on_track: mpsc::UnboundedReceiver<Arc<dyn TrackRemote>>,
    handler: &WebRtcHandler,
) -> Result<(), AppError> {
    info!("started main webrtc loop");

    let mut input = InputFilter::default();

    let mut moonlight_disconnected = false;
    let mut peer_was_disconnected = true;
    loop {
        if !stream.is_alive() {
            info!("stopping stream because the moonlight stream is dead");
            break;
        }

        let peer_state = { *handler.peer_state.lock().expect("lock peer state") };

        match peer_state {
            RTCPeerConnectionState::Connected => {
                if peer_was_disconnected {
                    // request idr after connecting
                    debug!("requesting idr after webrtc peers connected");
                    if let Err(err) = stream.send_raw(ControlPacket::RequestIdr) {
                        warn!(error = %err, "failed to request initial idr");
                    }
                }
                peer_was_disconnected = false;
            }
            RTCPeerConnectionState::Failed | RTCPeerConnectionState::Closed => {
                if !moonlight_disconnected {
                    input.release(&mut stream);
                    let _ = stream.disconnect();
                    moonlight_disconnected = true;
                }
            }
            _ => {
                peer_was_disconnected = true;
            }
        }

        select! {
            Some(data_channel) = async { if on_data_channel.is_closed() { pending().await } else { on_data_channel.recv().await } } => {
                let label = data_channel.label().await?;
                debug!(data_channel = ?label, "got data channel");

                if control_channel.try_add_channel(&label, &data_channel) {
                    continue;
                }
            }
            Some(track) = async { if on_track.is_closed() { pending().await } else { on_track.recv().await } } => {
                debug!("got remote track");

                if let Some(mic_channel) = &mut mic_channel {
                    mic_channel.set_track(track);
                }
            }
            result = stream.drive() => {
                if moonlight_disconnected {
                    continue;
                }

                let event = result?;

                match event {
                    MoonlightStreamEvent::Audio(AudioStreamEvent::OnFrame(frame)) => {
                        if !matches!(peer_state, RTCPeerConnectionState::Connected) {
                            continue;
                        }

                        audio_channel.on_frame(frame);
                    }
                    MoonlightStreamEvent::Video(VideoStreamEvent::SignalIdr) => {
                        debug!("requesting idr on behalf of the video stream (packet loss likely)");
                        if let Err(err) = stream.send_raw(ControlPacket::RequestIdr) {
                            warn!(error = %err, "failed to send idr");
                        }
                    }
                    MoonlightStreamEvent::Video(VideoStreamEvent::OnFrame(frame)) => {
                        if !matches!(peer_state, RTCPeerConnectionState::Connected) {
                            continue;
                        }

                        video_channel.on_frame(frame);
                    }
                    MoonlightStreamEvent::Control(ControlStreamEvent::Packet(packet)) => {
                        if let ControlPacket::ServerTermination { reason } = &packet {
                            info!(?reason, "relaying host termination to browser");
                            control_channel.send(packet);

                            // Keep SCTP alive until the viewer has received the message
                            // and closed the channel. Closing the peer immediately can
                            // discard the queued termination packet, especially over WAN.
                            let _ = tokio::time::timeout(
                                Duration::from_secs(5),
                                async {
                                    while !matches!(control_channel.drive().await, Ok(ControlChannelEvent::Closed) | Err(_)) {}
                                }
                            ).await;

                            return Ok(());
                        }
                        if let ControlPacket::HdrMode { enabled, sunshine } = &packet {
                            video_channel.set_hdr_enabled(*enabled, *sunshine);
                        }

                        control_channel.send(packet);
                    }
                    _ => {}
                }
            }
            result = video_channel.drive() => {
                let event = result?;

                match event {
                    VideoChannelEvent::SignalIdr => {
                        debug!("requesting idr because the webrtc client requested it");
                        if let Err(err) = stream.send_raw(ControlPacket::RequestIdr) {
                            warn!(error = %err, "failed to send idr");
                        }
                    }
                }
            }
            _ = input.webrtc_timeout(), if !moonlight_disconnected => {
                input.release(&mut stream);
            }
            result = control_channel.drive(), if !moonlight_disconnected => {
                let event = result?;

                match event {
                    ControlChannelEvent::Packet(packet) => input.relay(&mut stream, packet),
                    ControlChannelEvent::Closed => {
                        input.release(&mut stream);
                        info!("control channel closed");
                    },
                }
            }
            result = async { if let Some(mic_channel) = &mut mic_channel { mic_channel.drive().await } else { pending().await } } => {
                let event = result?;

                match event {
                    MicChannelEvent::OnFrame {
                        timestamp,
                        data,
                    } => {
                        stream.send_microphone_opus_data(timestamp, &data);
                    }
                    MicChannelEvent::Closed => {
                        warn!("the microphone channel got closed");
                    }
                }
            }
        }
    }

    Ok(())
}
