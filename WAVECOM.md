# Wavecom Play lejátszó

A `wavecom` ág alapja a Moonlight Web Stream `v3.1.0`. A magyar lejátszó a Play kapun keresztül, WebRTC kapcsolattal indul. Az oldalsáv és a statisztika rejtve marad. A vezérlősáv egérrel, érintéssel vagy az F2 billentyűvel nyitható meg. Az F2 helyi gyorsbillentyű, a játék nem kapja meg.

A lejátszó az első gesztusra próbálja elindítani a hangot, kezeli a teljes képernyőt, és megerősítést kér kilépéskor. A menüben elérhető a teljes GPL licenc és a forráskód. A kliens nem naplózza az érzékeny kapcsolati és bemeneti adatokat. Az ICE jelölteket a `Location` megérkezésétől sorban küldi. A játékban lenyomott egérgomb felengedését a vezérlősáv fölött is továbbítja.

## Egérkurzor játék közben

A lejátszó a játékterületen, a videón és a bemeneti rétegen alapból elrejti a helyi kurzort (`cursor: none`). Egérmozgásra a kurzor a vezérlősávval együtt jelenik meg. Három másodperc tétlenség után a sávval együtt eltűnik, ha a fókusz nincs a sávon, és nincs nyitott párbeszédablak. A sáv és a párbeszédablakok fölött a kurzor látható marad.

Az F2 és az érintés továbbra is megnyitja a sávot, de önmagában egyik sem jeleníti meg a helyi kurzort a játékterületen. Egérzárolás közben a böngésző kezeli a kurzort. A zárolás feloldása után a következő egérmozgás jeleníti meg újra. Az egérmozgás és a kattintások továbbítása, valamint az érintéses vezérlés változatlan.

## Kilépési üzenet

A beágyazott lejátszó a saját eredetét adja meg a szülőablaknak küldött üzenet céljaként.

```js
window.parent.postMessage({ type: "player_exit" }, location.origin)
```

Indítási hiba esetén az üzenet már a `Location` előtt megérkezhet. Megerősített kilépéskor, az adatfolyam végén vagy végzetes hiba esetén a `stream.stop()` kísérlete után érkezik, sikertelen bontáskor is. Az üzenet önmagában nem igazolja a szerveroldali lezárást. A szülőoldali kezelés a Play repó feladata.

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

A fordítás előállítja a TypeScript és WASM kötéseket, majd a webpack a `dist/` könyvtárba ír. A cím formáját a webpack ellenőrzi. Kiadás előtt ellenőrizd a díjmentes, bejelentkezés nélküli letöltést és a forráscsomag teljességét is.
