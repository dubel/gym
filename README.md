# Ring — gra bokserska (Three.js MVP)

```
npm install
npm run dev        # http://localhost:5173
```

## Sterowanie
| Akcja | Klawisz |
|---|---|
| Ruch (do/od przeciwnika, krążenie) | WASD / strzałki |
| Lewy / prawy prosty | LPM / PPM (lub J / K) |
| Lewy / prawy sierpowy | Q / E (lub U / I) |
| Lewy / prawy hak | Z / C (lub N / M) |
| Garda | Spacja / Shift / środkowy przycisk myszy |
| Zoom kamery | kółko myszy |
| Rewanż po walce | Enter |

## Zasady
- 3 rundy × 60 s, przerwa 4 s (+15 HP, pełna stamina). KO kończy walkę, inaczej decyzja na punkty (zadane obrażenia).
- Stamina: każdy cios kosztuje, zmęczenie osłabia i spowalnia ciosy; pudło kosztuje dodatkowo.
- Garda przepuszcza część obrażeń: proste 15%, sierpowe 35%, haki 50%; blok zjada staminę.
- Trafienie w trakcie zamachu przeciwnika = kontra ×1.3. Ciosy można łączyć w kombinacje (wciśnij następny w trakcie).

## Kamera (`src/camera.js`)
- Za plecami gracza na osi przeciwnik→gracz, z przesunięciem przez prawy bark i lekkim odchyleniem orbity, tłumiona przy krążeniu.
- Spring arm: przy ścianach/sprzęcie kamera dojeżdża bliżej.
- Liny, narożniki i rekwizyty w korytarzu widoku (8 próbek: głowa→kolana obu zawodników, promień 0.22 m) stają się przezroczyste.
- Gdy ciało gracza zasłania głowę/klatkę przeciwnika, gracz staje się półprzezroczysty.

## Pipeline assetów (`tools/`)
Źródła w `assets/src` (Sketchfab GLB), riggowanie i animacje z Mixamo (`assets/mixamo_out`, `assets/red_skin_idle.fbx`).
```
blender -b -P tools/build_boxer.py -- assets/mixamo_out/blue_skin_idle.fbx assets/mixamo_out assets/src/boxer_3.glb public/assets/boxer_blue.glb
blender -b -P tools/build_boxer.py -- assets/red_skin_idle.fbx assets/mixamo_out assets/src/boxer_light_2.glb public/assets/boxer_red.glb
blender -b -P tools/build_gym.py -- assets/src/training_gym.glb public/assets/gym.glb
```
`build_boxer.py` retargetuje animacje Mixamo „without skin” (inna poza spoczynkowa, obrót 180°) na szkielet ze skórą i przywraca materiały z oryginalnego GLB. `build_gym.py` rozbija ring na części (osobne zanikanie lin), decymuje gęste rekwizyty, kompresuje Draco (89 MB → 8 MB).

## Licencje
„BOXER 3”, „BOXER LIGHT 2” — PONCHIK; „Training Gym” — local.yany; Sketchfab, CC BY 4.0. Animacje: Adobe Mixamo.
