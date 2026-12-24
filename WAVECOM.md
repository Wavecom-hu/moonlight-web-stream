# Wavecom Play lejátszó

A `wavecom` ág alapja a Moonlight Web Stream `v3.1.0`. A magyar lejátszó a Play kapun keresztül, WebRTC kapcsolattal indul. Az oldalsáv és a statisztika rejtve marad. A vezérlősáv egérrel, érintéssel vagy az F2 billentyűvel nyitható meg. Az F2 helyi gyorsbillentyű, a játék nem kapja meg.

A lejátszó minden csatlakozáskor rögtön megpróbálja elindítani a hangot. Ha a böngésződ ezt nem engedi, a „Hang bekapcsolása” gomb látható marad. A lejátszó újra próbálkozik, ha kattintasz, megérinted a képernyőt, lenyomsz egy billentyűt vagy megnyomsz egy gombot a kontrolleren.

A lejátszó kezeli a teljes képernyőt, és megerősítést kér kilépéskor. A menüben elérhető a teljes GPL licenc és a forráskód. A kliens nem naplózza az érzékeny kapcsolati és bemeneti adatokat. Az ICE jelölteket a `Location` megérkezésétől sorban küldi. A játékban lenyomott egérgomb felengedését a vezérlősáv fölött is továbbítja.

## Egérkurzor játék közben

A lejátszó a játékterületen, a videón és a bemeneti rétegen alapból elrejti a helyi kurzort (`cursor: none`). Egérmozgásra a kurzor a vezérlősávval együtt jelenik meg. Három másodperc tétlenség után a sávval együtt eltűnik, ha a fókusz nincs a sávon, és nincs nyitott párbeszédablak. A sáv és a párbeszédablakok fölött a kurzor látható marad.

Az F2 és az érintés továbbra is megnyitja a sávot, de önmagában egyik sem jeleníti meg a helyi kurzort a játékterületen. Egérzárolás közben a böngésző kezeli a kurzort. A zárolás feloldása után a következő egérmozgás jeleníti meg újra.

## Töltőképernyő (w11)

Kapcsolódás közben a Wavecom szalagjele újra és újra megszövi magát. Hibánál és a játék végén a teljes jel áll. Csökkentett mozgás beállításnál nincs animáció. A lap ikonja a két szalagból hajtott play jel. A w12 óta a fordítás a `player.css` tartalmát a lapba is beírja, így már az első képkocka is a kész töltőképernyő.

## Játékvezérlés

A Rust híd WebRTC és WebSocket kapcsolaton is csak a kontroller adatait, az IDR kérést és a `WebState` állapotból a [chiaki-ng 1.10.1 alapértelmezett játékbillentyűit](https://github.com/streetpea/chiaki-ng/blob/v1.10.1/gui/src/settings.cpp#L2235-L2266) továbbítja. A billentyűk módosítók nélkül jutnak el a játékhoz. A nyers billentyűesemény, a beillesztett szöveg, az egér, a képernyőérintés és a toll nem jut át. A kontroller érintőpadja használható. Ha WebRTC kapcsolaton két másodpercig nem érkezik friss billentyűállapot, a híd felengedi a lenyomott játékbillentyűket.

## Hátralévő idő és mentési jelzés (w3)

A kapcsolat felépülésekor a beágyazott lejátszó bekapcsolja az üzenetfigyelőt, majd egyszer elküldi a `{ type: "player_ready" }` üzenetet a szülőnek. A cél a `location.origin`. Csak akkor fogad üzenetet, ha `event.source === window.parent` és `event.origin === location.origin`. Önálló lapon az időjelzés inaktív.

Az üzenetek közvetlenül átadott objektumok. Pontosan a táblázatban felsorolt saját mezőket tartalmazhatják, és minden szám biztonságos egész. Az `until` a játékidő végének pozitív UTC időbélyege ezredmásodpercben.

| `type` | További mezők | Fogadás |
|---|---|---|
| `playback_time` | `seq`, `until`, `remainingMs` | A sorszám pozitív és növekvő, értékeket átugorhat. A maradék legalább nulla. |
| `save_schedule` | `until`, `thresholds` | Az aktuális lejárat küszöbei percben, 1 és 525600 között, szigorúan csökkenő sorrendben. Az üres lista kikapcsolja a jelzést. |
| `save_notice` | `until`, `thresholds` | Az aktuális ütemezés nem üres részhalmaza, azonos lejárattal és sorrenddel. Több küszöb együtt egy jelzést ad. |

Az első érvényes mintáig a nyitott vezérlősávban „Idő frissítése…” látszik. A lejátszó a minta átvétele óta eltelt időt a `performance.now()` alapján vonja le, háttérből visszatérve azonnal újraszámol. A kijelzés két perctől megkezdett perceket mutat. Alatta egész másodpercre kerekít felfelé. Ha az így kapott érték kisebb mint 60, csak a másodperceket írja ki, például „Még 5 másodperc van hátra.” Egyébként a percet és a másodpercet is mutatja. Nullánál megáll. Ugyanahhoz a lejárathoz csak a kisebb maradékot veszi át. Frissebb sorszámú, eltérő lejáratú mintánál törli a régi ütemezést és jelzéseket, visszavont hosszabbításkor is. Az adatok csak memóriában élnek.

A szülő időzíti a mentési jelzéseket. Ütemezés nélkül is láthatod az időt. A felső sáv zárt vezérlés mellett is megjelenik az aktuális maradékkal. Körülbelül 12 másodpercig látható, az utolsó küszöbnél a játék végéig. A `role="status"` jelzéshez nem kell fókuszt váltanod, a kattintás a játékhoz jut. A mentést te végzed a játékban. Bontáskor a lejátszó eltünteti a jelzést, leállítja a frissítést és eltávolítja a figyelőket. Az idő kijelzése önmagában nem bontja a kapcsolatot.

### Ellenőrzés

Node.js 26 alatt futtasd az `npm run test:wavecom` parancsot. A beépített tesztfuttatóval a próbák csomagtelepítés és fordítás nélkül futnak. A valódi lejátszóban külön próbáld ki az F2 billentyűt, az automatikus elrejtést, az egérzárolást, a hangot, a kontrolleres játékot és a kilépés megerősítését aktív jelzés közben is. Képernyőolvasóval ellenőrizd a jelzés felolvasását, csökkentett mozgás mellett pedig az azonnali megjelenést.

## Kilépési üzenet

**Előbb a kaput kell frissíteni.** A wavecom-play #449 előtti kapu eldobja a kétmezős üzenetet. A beágyazott lejátszó a saját eredetét adja meg célként.

```js
window.parent.postMessage({ type: "player_exit", reason }, location.origin)
```

A kapu a `stream_error`, `fatal`, `rtc_failed`, `rtc_closed` és `ice_failed` okokat kapcsolathibaként jelzi. A `user`, `unload`, `stream_ended` és `expired` rendes kilépésnek számít.

Indítási hibánál az üzenet oka `fatal`, és már a `Location` előtt megérkezhet. Futó lejátszásnál a lejátszó a bontási kísérlet után egyszer jelez, akkor is, ha a `stream.stop()` hibát dob. Ez nem igazolja a szerveroldali lezárást.

RTC- vagy ICE-hibánál a szülő `fatal` okot kap. Az azonos eredetű `DELETE /connection` kérés diagnosztikai `X-Playback-Exit` fejlécében a lejátszó a helyi `peer.close()` előtt pontosíthatja ezt az okot.

A szülőoldal a saját WSS-kapcsolatának `4001` zárókódja vagy az utolsó érvényes időminta alapján jelezheti a lejáratot. A lejátszó kizárólag az azonos eredetű szülőablaktól fogadja el a pontosan egy mezős `{ type: "playback_expired" }` üzenetet. Ekkor „A foglalás véget ért.” jelenik meg. A késői RTC-hiba ezt már nem írhatja felül.

## Kiadási fordítás a NAB6 gépen

Dockerben a `rust:1.100.0-bookworm` képből indulj, Node.js `26.4.0` és npm `11.17.0` használatával. A kiadáskor beállított `WAVECOM_SOURCE_URL` változót a `docker run` parancs `--env WAVECOM_SOURCE_URL` kapcsolójával add át a konténernek.

Production módban kötelező a nyilvános fork adott címkéjéhez tartozó teljes forrásarchívum HTTPS-címe. A várt útvonal `/<szervezet>/<tároló>/archive/refs/tags/<címke>.tar.gz` vagy ugyanez `.zip` végződéssel. Csak fejlesztői módban van helyőrző.

A konténerben a címkéhez tartozó tiszta forrás gyökeréből futtasd a következő parancsokat.

```sh
rustup target add wasm32-unknown-unknown
cargo install --locked wasm-bindgen-cli --version 0.2.128
npm ci
npm run build
```

A `Cargo.wasm.lock` a generált WASM csomag függőségeit rögzíti, az `npm run build` ezt másolja a helyére. Nélküle a kiadás a fordítás napján elérhető csomagverzióktól függne. Szándékos frissítéskor a fordítás utáni `rust_modules/wasm/Cargo.lock` fájlt vedd át.

A w10 óta a `web-server` program is ebből a forrásból készül, mert a bemenet szűrése benne van. Ugyanebben a konténerben futtasd:

```sh
cargo test --locked --bin web-server
cargo build --release --locked --bin web-server
```

A csomagba a `target/release/web-server` kerül.

A fordítás előállítja a TypeScript és WASM kötéseket, majd a webpack a `dist/` könyvtárba ír. A cím formáját a webpack ellenőrzi. Kiadás előtt ellenőrizd a díjmentes, bejelentkezés nélküli letöltést és a forráscsomag teljességét is.
