# Pruebas previas (Task 1) — 2026-12-06

## Entorno

- `uv sync` con Python 3.12: todo instala. Añadidos: `beat-this` (PyPI), `all-in-one-mlx`, `demucs-mlx[convert]` (lo exige All-In-One la primera vez para convertir el modelo de separación; ~160 MB en `~/.cache/demucs-mlx`).
- Remotion 4.0.548 con Node 26: funciona.

## Descarga de originales desde iCloud

- **El método por defecto de osxphotos (AppleScript sobre la app Fotos) se cuelga**: 10 min en "Exportando", hubo que cerrar Fotos a mano, y osxphotos terminó con **código 0** y `exported: 0, missing: 3`. Fallo silencioso: hay que comprobar el resultado, no el código de salida.
- **`--use-photokit` funciona**: sin abrir Fotos ni pedir permisos nuevos. Foto HEIC (2,2 MB) en segundos; vídeo del dron de 103 s (995 MB) y vídeo del iPhone (95 MB) en menos de un minuto.
- Rama: `export_originals` usa **PhotoKit siempre** y verifica que cada archivo pedido existe; si falta alguno, `ExportError`.

## Formatos del material

| Fuente | Códec | Tamaño | Color | fps | Otros |
|---|---|---|---|---|---|
| Dron DJI (`dji_fly_*_video_beautify.mp4`) | HEVC 8 bits | 3840x2880 (4:3) | **SDR BT.709** | 59,94 constantes | sin rotación |
| iPhone 18 Pro (`IMG_0108.MOV`) | HEVC 10 bits | 3840x2160 | **HDR HLG (BT.2020)** | **variable** (~30) | **rotación −90°** (vertical) |
| iPhone 18 Pro (`IMG_0105.HEIC`) | HEIC | — | **Display P3** | — | — |

Rama: la conversión HDR→SDR solo afecta a los vídeos del iPhone. El dron se usa tal cual (solo se reescala/recorta y se pasa a 30 fps). Las fotos se convierten a sRGB (`sips -m "sRGB Profile.icc"`).

## HDR → SDR

- **AVFoundation** (`tm/native/sdr_export.swift`, compilado a `tools/sdr_export`): `AVAssetExportSession` con composición de vídeo en BT.709. Aplica la rotación. 5 s de 4K en 3 s. Resultado natural: tonos de piel correctos, cielo con detalle, ligeramente más vivo que una conversión ingenua de ffmpeg (que queda lavada).
- **libplacebo**: no probado. **Ruling**: requería sustituir el ffmpeg de Homebrew o descargar un binario de terceros, y AVFoundation es el mismo tone mapping que usa Fotos con un resultado ya bueno. Se retoma solo si se ven problemas de color en el borrador.
- Rama elegida: **AVFoundation** para todo vídeo con `color_transfer` HLG o PQ.

## Música

Pista de prueba: Hans Zimmer, "Time" (276 s), descargada con yt-dlp en WebM/Opus.

- **Beat This! no lee WebM/Opus**: hay que decodificar a WAV antes (ffmpeg). En MPS: 6 s. Detecta 289 golpes (63,8 BPM) y 97 compases.
- **All-In-One (MLX)**: 39 s la primera vez (incluye la conversión del modelo). Da 125 BPM (el doble: ambigüedad de octava habitual en una pieza lenta), 529 golpes, 133 compases y **límites de sección cada ~15 s, alineados con frases de 8 compases**. Las etiquetas son pobres en esta pieza orquestal (casi todo "intro"/"solo"), pero los límites sirven.
- Rama: golpes y compases de **Beat This!**; límites de sección de **All-In-One** (las etiquetas no se usan para decidir); energía con librosa para saber qué sección es alta o baja. La densidad de cortes se decide por energía, así que la ambigüedad de tempo no afecta.

## Remotion

- **El navegador de Remotion no se puede descargar**: `remotion.media` no responde (timeout, también fuera del sandbox). **Ruling**: se usa el **Google Chrome instalado** (`--browser-executable "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --chrome-mode chrome-for-testing`). Si algún día se puede, `npx remotion browser ensure` y se quita la opción. **Resuelto (2026-12-09)**: ya baja (`npx remotion browser ensure`), y tm usa chrome-headless-shell de Remotion: el borrador va unas 6 veces más rápido y el final unas 3,7 (ver `CONCURRENCY` en `tm/render.py`).
- Render de 5 s (foto con zoom suave + clip + música): 27 s a 960x540 y 19 s a 1920x1080, incluyendo ~10-15 s fijos de empaquetado. Fotogramas correctos, 30 fps, audio presente.
- Estimación para un tráiler de 30 s: 1-1,5 min de render + preparación de intermedios. Dentro del objetivo de ~2 min para el borrador.

## Render nativo (2026-12-09)

- **Por qué**: lo que cuesta en Remotion es sacar cada fotograma de Chrome, no pintarlo. `tm/native/render.swift` compone el mismo props.json con las piezas de Apple, como Final Cut o Fotos (AVFoundation decodifica y codifica por hardware, Core Image pinta en Metal, Core Text escribe), y `tm.native` mezcla el sonido con ffmpeg. Disney (5683 fotogramas): el borrador en 9 s, frente a 65 s con Remotion, y el final en 20 s, frente a 114. Codificado a calidad constante, como el crf de Remotion (`tm.native.QUALITY`): igual de nítido, el borrador pesa 92 MB frente a 57 y el final 457 frente a 484.
- **Encendido**: el de por defecto, en borradores y finales; con `remotion` en el archivo `motor` de TM_HOME (que la app también ve) o en `TM_ENGINE`, se vuelve a Remotion. Si falla, el render se rehace con Remotion y lo dice en el log, en la salida de tm y en `engine` y `fallback` del estado (la app lo dice en la barra de progreso: Remotion tarda más); parar el render no lo rehace.
- **Igual que Remotion** (`tests/test_native.py`, los dos motores con los mismos props sintéticos, fotograma a fotograma: uno a 540p con cada pieza y otro a 1080p con lo demás, como el fundido a negro entre planos, acentos sobre clips, un negro, rótulos sin sub y el sonido en tramos; a 1080p, color medio ±0,7, píxel a píxel ≤ 0,9 y sonido ±0,07 dB): color medio ±1,1 de 255 en todo el montaje; píxel a píxel (a 192×108) ≤ 1,4 de media en cada fotograma; los colores saturados ±3 por canal; el fotograma del clip, el mismo; tarjetas y rótulo, ±1 px; sonido ±1 dB cada 100 ms. Con Disney: el borrador ±3,3 de 255 y el final ±2,2, y los dos ±0,09 dB.
- **Lo que hubo que copiar de Chrome**: componer en sRGB sin linealizar y leer los clips con sus valores tal cual; pasar de RGB a YUV con la matriz BT.601 sin etiquetarla, como ffmpeg con el espacio de color por defecto de Remotion (el codificador de Apple, si recibe RGB, convierte siempre con la BT.709: los verdes saturados se iban 20 niveles), y las mismas etiquetas de color en el MP4; el texto colocado en su línea base, con la caja de línea del CSS y el ascendente y el descendente redondeados a px; y quitar el espaciado que Core Text añade según el tamaño (tabla `trak` de SF Pro: +0,40 px por letra a 31 px), que HarfBuzz, el de Chrome, no aplica.
- **Lo que queda distinto, a propósito**: la letra la dibuja Core Text y no Skia, que sube el contraste de los bordes: en las tarjetas (Georgia) el texto nativo tiene un 6 % menos de tinta y bordes algo más suaves; a tamaño normal no se ve (0,17 de 255 de media en la tarjeta). Una curva sobre el alfa ni el redondeo de la línea base lo acercan.

## Casi repetidas (Task 4)

- Distancia euclídea entre huellas de Vision (vectores de 768, norma 1). En las 31 fotos de Sant Pau d'Ordal: ráfagas idénticas 0,12-0,20; misma pose con leves cambios 0,20-0,26; misma persona y lugar con otra pose o encuadre 0,28-0,45; escenas distintas > 0,45.
- **Umbral 0,26 y 90 s**: 31 fotos → 14 grupos (ráfaga de retratos frontales en uno, las 5 de grupo en otro, los 5 selfies de grupo en otro; poses distintas quedan separadas). Conservador a propósito: solo agrupa repeticiones claras; la redundancia editorial (demasiados retratos de la misma persona) la resuelve el director.
- Las imágenes sintéticas (formas planas) engañan a Vision: escenas distintas quedan a 0,3-0,45 y un desenfoque leve dispara la distancia. Los tests usan variantes con ruido y desplazamiento, no desenfoque.
