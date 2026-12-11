# Ring — gra bokserska (Three.js MVP)

```
make run           # dev server w tle: http://127.0.0.1:5179/ (log: .vite.log)
make stop          # zatrzymuje go
make status
make build         # produkcyjny build do dist/
```

Bez make: `npm install && npm run dev`. Wersja online: https://dubel.dev/gym/ (deploy przy każdym pushu na `main`).

## Tryby
Menu na starcie (strzałki / W S + Enter, mysz albo krzyżak / lewa gałka + A):
- **Sparing** — walka z AI na 3 rundy w ringu, trzy poziomy: łatwy (rzadko czyta ciosy, długie przerwy między kombinacjami, słabsze ciosy), średni, trudny (czyta 9/10 ciosów wysoko/nisko, często robi uniki i zawsze kontruje, ciosy ×1.15).
- **Trening** — swobodne chodzenie po sali i bicie w worki. Z dala od worka postać chodzi zwykłym krokiem (animacja Mixamo „Walking”, na postoju „Looking Around”), ruch względem kamery: postać idzie tam, gdzie wskazuje gałka / WASD, kamera dojeżdża za plecy przy marszu do przodu. Bliżej niż 1,5 m od worka postać ustawia się do niego jak do przeciwnika (ruch i krążenie jak w ringu), puszcza go na 2,1 m. Worek to wahadło fizyczne (35 kg) na łańcuchu z belki: proste odpychają, sierpowe pchają w bok i skręcają, haki głównie podbijają. Rozbujany worek, w którego tor się wejdzie, odpycha gracza (mocniej rozpędzony zachwiewa nim, nigdy nie przewraca) i sam odbija się, tracąc impet. Uderzenie w worek i brzęk łańcucha mają własne dźwięki.

Esc / Menu w trakcie gry: pauza z wyjściem do menu głównego.

## Sterowanie
Pad Xbox: każdy cios ma własny przycisk, lewa strona pada to lewa ręka (bumpery proste, triggery sierpowe, X/B haki); garda na A/Y, uniki prawą gałką.

| Akcja | Klawiatura / mysz | Pad Xbox |
|---|---|---|
| Ruch (do/od przeciwnika, krążenie) | WASD / strzałki | lewa gałka |
| Lewy / prawy prosty | LPM / PPM (lub J / K) | LB / RB |
| Lewy / prawy sierpowy | Q / E (lub U / I) | LT / RT |
| Lewy / prawy hak | Z / C (lub N / M) | X / B |
| Garda wysoka (trzymaj) | Spacja / środkowy przycisk myszy | A |
| Garda niska (trzymaj) | Shift | Y |
| Unik w lewo / w prawo / odchylenie | F + A / D / S | prawa gałka w lewo / w prawo / w dół |
| Wstawanie po nokdaunie | wciskaj J / K / LPM | wciskaj przyciski ciosów |
| Kamera | kółko myszy (zoom) | krzyżak: lewo/prawo odchylenie, góra/dół zoom |
| Pauza / menu | Esc / P | Menu |
| Rewanż po walce / wyjście do menu | Enter / Esc | A / B |

Wibracje pada: trafienie gracza (mocne), blok, trafienie przeciwnika (lekkie).

## Dźwięk
Syntetyzowany w Web Audio (`src/audio.js`), z panoramą względem kamery: zamach, wydech przy ciosie, trafienie w głowę/korpus, blok, pudło, kroki po ringu (czasem pisk butów), stęknięcie przy trafieniu, sapanie poniżej 45% staminy, gong, uderzenie w worek, brzęk łańcucha.

## Zasady
- 3 rundy × 60 s, przerwa 8 s w narożniku (+15 HP): statystyki rundy (trafione/zadane, mocne ciosy, na korpus, w gardę, obrażenia, nokdauny) i karty sędziów; Enter / A pomija. KO / TKO kończy walkę, inaczej decyzja trzech sędziów.
- Sędziowie punktują każdą rundę 10–9 (10–10 przy wyrównanej), każdy waży trochę inaczej obrażenia, liczbę trafień i mocne ciosy (sierpowe, haki); nokdaun to −1 pkt. Decyzja jednogłośna, niejednogłośna, większościowa albo remis.
- Na start rundy kamera robi przelot nad ringiem. Po nokaucie powtórka decydującego nokdaunu: zwolnione tempo (0,4×), kamera z boku jedzie za upadającym (Enter / A pomija).
- Trafienie liczy się tylko przy kontakcie rękawicy: prawy prosty i sierpowe trafiają w głowę, jab i haki także w korpus. Za daleko albo obok = pudło.
- Unik (skłon w bok, odchylenie z krokiem w tył) zabiera ciało z linii ciosu; cios przeciwnika chybiony w trakcie uniku daje kontrę ×1.5. Unik w bok nie działa na sierpowe (lecą łukiem), odchylenie tak.
- 0 HP = nokdaun: sędzia liczy do 10, wstajesz, wciskając przyciski ciosów (z każdym nokdaunem trzeba więcej). Po wstaniu 38/26/15 HP. Trzy nokdauny w rundzie = TKO.
- Ciosy na korpus zabierają staminę i obniżają jej maksimum w rundzie (do 50%; czerwony koniec paska).
- Garda wysoka chroni głowę, niska korpus — cios w odsłonięte miejsce przechodzi w całości.
- Czyste trafienia w głowę nabijają pasek oszołomienia (fioletowy). Pełny: zawodnik chwieje się 2,4 s bez możliwości ciosu i gardy, obrażenia ×1.3; gracz widzi rozmazany obraz. Pasek opada po ~1 s bez trafienia.
- Upadający zawodnik zostaje w ringu (lądowanie jest korygowane przy linach).
- Stamina: każdy cios kosztuje, zmęczenie osłabia i spowalnia ciosy; pudło kosztuje dodatkowo.
- Garda przepuszcza część obrażeń: proste 15%, sierpowe 35%, haki 50%; blok zjada staminę.
- Trafienie w trakcie zamachu przeciwnika = kontra ×1.3. Ciosy można łączyć w kombinacje (wciśnij następny w trakcie).

## Kamera (`src/camera.js`)
- Za plecami gracza na osi przeciwnik→gracz, z przesunięciem przez prawy bark i lekkim odchyleniem orbity, tłumiona przy krążeniu.
- Spring arm: przy ścianach/sprzęcie kamera dojeżdża bliżej.
- Liny, narożniki i rekwizyty w korytarzu widoku (8 próbek: głowa→kolana obu zawodników, promień 0.22 m) stają się przezroczyste.
- Gdy ciało gracza zasłania głowę/klatkę przeciwnika, gracz staje się półprzezroczysty.

## Pipeline assetów (`tools/`)
Źródła w `assets/src` (Sketchfab GLB), riggowanie i animacje z Mixamo (`assets/mixamo_out`, `assets/red_skin_idle.fbx`). Katalog `assets/` nie jest w repo (licencja Mixamo nie pozwala rozpowszechniać surowych plików animacji); gotowe modele są w `public/assets`.
```
blender -b -P tools/build_boxer.py -- assets/mixamo_out/blue_skin_idle.fbx assets/mixamo_out assets/src/boxer_3.glb public/assets/boxer_blue.glb
blender -b -P tools/build_boxer.py -- assets/red_skin_idle.fbx assets/mixamo_out assets/src/boxer_light_2.glb public/assets/boxer_red.glb
blender -b -P tools/build_gym.py -- assets/src/training_gym.glb public/assets/gym.glb
```
`build_boxer.py` retargetuje animacje Mixamo „without skin” (inna poza spoczynkowa, obrót 180°) na szkielet ze skórą, przywraca materiały z oryginalnego GLB i odpina normal mapę skóry (po Mixamo nie pasuje do normalnych → trójkątne artefakty na plecach). `build_gym.py` rozbija ring na części (osobne zanikanie lin), decymuje gęste rekwizyty, kompresuje Draco (89 MB → 8 MB).

## Licencje
„BOXER 3”, „BOXER LIGHT 2” — PONCHIK; „Training Gym” — local.yany; Sketchfab, CC BY 4.0. Animacje: Adobe Mixamo.
