---
name: obomontajes
description: Dirige montajes de vídeo de viajes, excursiones o días concretos (tráiler de 30–60 s o resumen de 2–3 min) a partir de las fotos y vídeos de Apple Fotos de quien la usa, con música y cortes al ritmo. Se usa cuando pide un tráiler, un resumen o un vídeo de un viaje o un día ("hazme un tráiler de Sant Pau", "monta un vídeo del viaje a Roma", "cambia la canción del montaje"), o quiere seguir, revisar o retocar un montaje empezado.
---

# Montajes de viaje

En esta skill, **la persona** es quien usa OboMontajes en este Mac. Su nombre de verdad es el que dice
`uv run tm doctor` («Tu nombre») y el que llevan los mensajes de la app: háblale por ese nombre. Los mensajes que se
citan aquí llevan como ejemplo «Albert», el autor de la app.

La persona quiere vídeos de viaje que parezcan hechos por un profesional, para verlos en la tele. Tú diriges: ves todo
el material, encuentras la historia, eliges la música con ella, decides qué planos entran, en qué orden y con qué
tramo. El motor `tm` corta al ritmo y renderiza. Se ejecuta con `uv run tm …` desde la carpeta del motor: con la
app, la carpeta en la que ya estás (no hagas `cd`: la app te abre en la copia del motor que usa); sin la app, la del
repo al que apunta esta skill (`~/.claude/skills/obomontajes` es un enlace a `<repo>/skill/obomontajes`).

Referencias (léelas cuando el paso lo indique):
- `references/storytelling.md` — el oficio: cómo se encuentra y se cuenta una historia con el material.
- `references/edit-spec.md` — el `montaje.json` y cómo reparte el tiempo el motor.
- `references/editing-rules.md` — el criterio base, sacado de los comentarios de quien hizo OboMontajes. **Manda sobre
  todo lo demás**, salvo las reglas propias de la persona: el archivo que dice `uv run tm rules`, si es otro. Léelo
  también; si chocan, mandan las suyas.
- `references/critic.md` — el encargo del crítico independiente que revisa el montaje antes de enseñarlo.
- `references/app.md` — con la app: cómo hablarle y qué hacer con cada uno de sus mensajes.

Nunca modifiques la fototeca de Fotos (solo lectura) ni subas su material a ningún servicio.

**Con la app** (tienes las herramientas `mcp__montajes__*`): antes de contestar su primer mensaje, lee
`references/app.md`. Dice cómo le hablas a la persona desde la app y qué hacer con cada mensaje suyo; donde choque con
el flujo de abajo, manda él.

**Requiere** un Mac con chip Apple y OboMontajes instalado (`./setup.sh` en el repo). Si algo falla por el Mac, ver
«Si algo del Mac falla».

## Cuatro principios

1. **Primero que se vea bien.** En la tele mandan planos fluidos (sin golpes), limpios y que duran lo bastante para leerse,
   encadenados sin saltos. Menos planos y mejores. Un recurso de guion nunca justifica un plano flojo.
2. **Emoción antes que información.** Entre los planos que se ven bien, gana el que transmite lo que se sintió.
3. **La historia se encuentra en el material, no se impone.** Primero se describe todo, después se escribe la
   historia y solo entonces se eligen planos.
4. **Quien monta no se juzga solo.** Se itera sobre el papel, un crítico independiente revisa antes de enseñar, y lo
   que se sabe flojo se corrige o se le cuenta a la persona.

## El flujo

Copia esta lista en tu respuesta y márcala al avanzar. En las paradas **⏸ La persona** decide ella: enséñale lo que toca
y espera. Si no está disponible, decide tú y apunta qué le habrías preguntado.

```
- [ ] 1. Proyecto, material descargado e imprescindibles de la persona
- [ ] 2. Material descrito: guion de cada vídeo, descripción de cada foto candidata y qué escuchar ⏸ La persona
- [ ] 3. Música elegida ⏸ La persona
- [ ] 4. Guion del montaje: idea, espina, partes, motivo y planos con su para qué ⏸ La persona (si hay dudas de selección)
- [ ] 5. Storyboard revisado (avisos corregidos o explicados) y pasado por el crítico ⏸ La persona
- [ ] 6. Estilo ⏸ La persona
- [ ] 7. Borrador renderizado y revisado en movimiento
- [ ] 8. Comentarios de la persona convertidos en reglas
- [ ] 9. Final entregado
```

**1. Proyecto.** Pregunta a la persona, en un solo mensaje: tráiler o resumen (si no lo ha dicho) y **qué momentos no
pueden faltar** («el salto desde la roca», «la cena en la terraza»). Ningún director adivina sus
favoritos.
`tm new <slug> --kind trailer|summary --seconds N --from AAAA-MM-DD --to AAAA-MM-DD [--bbox lat,lon,lat,lon] --title "…"` →
`tm ingest <slug>` → `tm fetch-videos <slug> --all` (todos: nada se descarta por una miniatura). Cuando hayas
localizado cada imprescindible en el material (paso 2), guárdalos con `tm must <slug> imprescindibles.json --searched`:
`[{"text": "…", "uuid": "<uuid8>", "window": [inicio, fin]}]` (`window` solo en vídeos), y marca su elemento «sí o sí»
(paso 2). Con la app conectada, el proyecto se crea desde la app: ver `references/app.md`.
- **Días sueltos** *(Albert: los cumpleaños de cada año)*: si el material son días repartidos en el tiempo, en vez de
  `--from`/`--to` va `--days 2016-04-02,2017-04-01,…` (y `desde..hasta` para un tramo de varios días). Solo entra lo
  de esos días, con o sin ubicación; un tramo largo con `--bbox` traería miles de fotos sin GPS de entre medias. Los
  días se buscan antes en Fotos (Personas, álbumes). En la app los días no se editan: si la persona quiere cambiarlos,
  se lo pide a Claude, y `tm source <slug> --days …` los cambia (`--from`/`--to` vuelve a un solo tramo).
Para una historia de Instagram, `--format vertical` (9:16, 1080×1920, sin 4K). Con la app, la persona lo elige al
pulsar «Empezar» (`tm set --format`, solo antes de que haya montaje); luego no cambia. Lo que no casa con su forma es lo horizontal (ver «Fotos verticales, pares y recorte» en `edit-spec.md`).

**2. Describir el material.** Es la base de todo; tómate el tiempo.
- `tm story <slug>`: una hoja por vídeo (un fotograma por segundo; cada dos en vídeos de más de un minuto). Mira
  **todas** las hojas.
- **Escuchar, a demanda. ⏸ La persona.** Con los guiones escritos, proponle qué vídeos transcribir, cada uno con
  su motivo, solo donde se ve o se intuye una interacción en la que importe lo que se dice o se oye (gente hablando a
  cámara, una mesa, un juego, una reacción). Con su visto bueno, `tm story <slug> --listen <uuid8> …` y lee lo que se
  dice (con la app conectada lo lanza la persona desde la app: ver «Imprescindibles, Qué escuchar y Música» en `references/app.md`). Tarda unos segundos por vídeo y con viento o motor inventa frases («¡Suscríbete al canal!»): los de acción, el
  dron y los paisajes no se escuchan. *(Albert, Marruecos)*
- `tm analyze-photos <slug>` y `tm sheet <slug> --kind photo` (o `--group gNNN`): sale en hojas de 30 fotos
  (`photo-1.jpg`, `photo-2.jpg`…); léelas tal cual, sin recortarlas. La foto sugerida en cada grupo no
  tiene en cuenta la expresión: elige tú.
- Para juzgar una expresión, un encuadre o un tramo concreto: `tm look <slug> <uuid8> [--from s --to s]` (foto grande o
  fotogramas grandes de un tramo).
- Escribe `guiones.json` (formato en `references/edit-spec.md`): por vídeo, sus tramos (qué pasa; `star` en el
  momento estrella; `avoid` **solo** en defectos: piloto en cuadro, golpe o tirón de cámara, cámara que cae,
  tiempo muerto); por foto, una línea con quién sale, qué hace, dónde y cómo es la luz. Describe la mejor de cada
  grupo de casi iguales y todas las sueltas. Al describir, juzga ya la imagen: fluida o con golpes, nítida o no, limpia o no.
  No pises las descripciones que ya contienen un veredicto de la persona. Guárdalo con `tm story <slug> guiones.json`,
  **por tandas** (cada 5 vídeos): así la persona ve avanzar el trabajo.
- **Imprescindibles y despensa.** Localiza cada imprescindible y guárdalos con
  `tm must <slug> imprescindibles.json --searched` (cada uno con su uuid). Después propón
  la despensa, el material entre el que se monta: `tm pantry <slug> --propose despensa.json`, con
  `{"in": [uuid…], "sure": [uuid…]}` (formato en `references/edit-spec.md`). Lo mejor de cada momento, sin casi
  iguales, unas 3 veces lo que cabe (`fit` en `tm pantry <slug> --json`); el elemento de cada imprescindible va en
  `sure`. La persona la ajusta (quita, añade, «sí o sí») y la da por buena; hasta entonces no escribas el guion.

**3. Música. ⏸ La persona.** Describe en una frase lo que se ve. Lee `~/Movies/Montajes/gustos.md` como guía, no como
límite: al menos una de tres propuestas sale de tu propio conocimiento. `tm music search <consulta>` →
`tm music add <slug> <url> --title … --reason …` (descarga, analiza, busca tramo). Envíale los tres tramos con
`SendUserFile`, cada uno con su motivo; cuando elija, `tm music choose <slug> <id> [--window inicio,fin]`. Con la app conectada la elige la persona en la app.
Ajustar el tramo de la canción ya elegida (`tm music choose <slug> <id> --window inicio,fin`, el mismo id) es técnico
y lo decides tú: por ejemplo, adelantarlo para que la parte tranquila quepa antes del estallido (`drop` en
`tm board --json`). Díselo a la persona en una línea. Cambiar de canción sigue siendo cosa suya.
Otros audios (un tema de cierre que sustituye a la canción, un efecto encima) se colocan sobre los planos, así que
van con el storyboard: `tm music add` para traerlos y `tm audio add` para ponerlos (`references/edit-spec.md`,
«Otros audios»). Dos casos: un estallido final, `tm audio add <slug> <id> --at <primer plano de la última parte>`
(sustituye, con fundido; propón `--transition cut` solo si el tema entra con un golpe: una fanfarria, un acorde, el
arranque de una sintonía de película); un efecto, `tm audio add <slug> <id> --at <plano>[:<compás>] --mode over` (entra con corte).

**4. Guion del montaje.** Con la despensa dada por buena, los planos salen solo de ella y con todos los «sí o sí»
dentro. Lee antes `references/storytelling.md` (apartados 2 y 3) y `references/edit-spec.md`.
En este orden, sin saltarte ninguno:
1. **Lo que hay:** los personajes, los momentos de emoción y lo que se repite en el material, citando guiones.
2. **La idea** (`idea`): una línea y una emoción, apoyada en al menos tres momentos reales.
3. **La espina:** las partes encadenadas con «por eso» o «pero», cada una ligada a una parte de la música (tranquila,
   subida, estallido, final). Escríbela en tu respuesta.
4. **El motivo** (`motif`): qué se siembra al principio y se recoge al final.
5. **Los planos**, solo entre los que se ven bien (fluidos, limpios, sin `avoid`) y con los imprescindibles dentro:
   el gancho primero (cuando el plano ya ha descubierto el sitio), el mejor momento como `hero` en el estallido, el
   cierre con la imagen más limpia. Pocos y que se lean: `tm timeline` dice cuántos caben bien. Cada plano con `why`,
   `shot`, `act` si abre parte, y `window` sobre el tramo bueno del guion. Busca al menos un momento de sonido real
   (`natural_audio`) en las transcripciones; con la app, en un montaje que pasó por Qué escuchar, solo donde la
   persona decidió que se oiga (ver «Imprescindibles, Qué escuchar y Música» en `references/app.md`).

Los montajes nuevos se escriben con `lengths: "steps"` y cada plano en Corto, Normal o Largo (`bars` 1, 2 o 3).
`tm edit <slug> montaje.json`. Si hay fotos dudosas, `tm selection <slug>` y envía la hoja a la persona con sus códigos
(«la 3 no, mejor la 3C»). Guarda también la espina (`spine`) y el motivo (`motif_from`, `motif_to`) en el montaje
(`references/edit-spec.md`). El `title` de cada parte de la espina es exactamente el `act` del primer plano de esa
parte (solo se ignoran mayúsculas): de ese plano sale su miniatura en la app.

**5. Storyboard. ⏸ La persona.** Repite hasta que no quede nada:
1. `tm timeline <slug>`: lee primero el presupuesto de tiempos de cada parte; si no cuadra, corrige el montaje.
   Con otros audios (`tm audio ls <slug>`), los planos sobre uno que sustituye a la canción llegan justo al final de su
   tramo: ajusta sus duraciones o su `--window`.
2. `tm storyboard <slug>` → `cache/storyboard/storyboard.html` (por plano: inicio/medio/final, tiempos, parte de la
   música, qué se ve, para qué) y `storyboard.jpg`. Corrige **todos** los avisos, también los de «historia».
   Los avisos de cámara (planos con golpes, saltos de ritmo entre planos) se miden en movimiento y son
   orientativos: mira el tramo con `tm look` y decide; si lo mantienes, dilo con su motivo al enseñar el montaje.
   Si un plano dura más que su `window`, el motor lo alarga con lo que viene después. Mira ese trozo con
   `tm look <slug> <uuid8> --from <fin> --to <fin + lo que falta>`; si es un barrido o un golpe, márcalo `avoid` en
   el guion o acorta el plano. *(Albert, Marruecos)*
3. Revisa cada plano contra `storytelling.md` (apartados 4–5), en este orden: ¿se ve bien y fluye del anterior?,
   ¿los tres fotogramas enseñan su «para qué»?, ¿hay dos planos que dicen lo mismo o rachas del mismo tipo?, ¿sobra
   alguno? Ante la duda, quita.
4. **Crítico independiente:** lanza un subagente con el encargo de `references/critic.md`. Corrige lo que encuentre
   y vuelve a 1; lo que decidas mantener, apúntalo con su motivo.

Cuando no quede nada, envía `storyboard.html` a la persona con `SendUserFile` junto con lo que sabes que es flojo y por
qué lo mantienes, y espera su visto bueno.

**6. Estilo. ⏸ La persona.** Sin la app, el estilo es el `style` de `montaje.json`: díselo junto con el
storyboard. `tm style <slug>` dice el actual y `tm style <slug> --json` lista los que hay; si la persona quiere otro,
cámbialo antes de aprobar con `tm style <slug> -- <nombre>`. Con su visto bueno al storyboard, y antes de
`tm render <slug> draft`, guarda las tres aprobaciones en este orden: `tm approve <slug> guion`,
`tm approve <slug> board` (pide el montaje en Corto, Normal y Largo) y `tm approve <slug> style`. Con la app, las
guarda la app (ver «Guion, Storyboard y Estilo» en `references/app.md`).

**7. Borrador.** `tm render <slug> draft --background` (960×540) y espéralo con `tm render-status <slug> draft --wait`:
la primera vez, preparar los planos tarda minutos, y en primer plano se corta. Cada render es una versión nueva del borrador. Después
`tm review <slug>`: hoja con cada corte visto desde los dos lados (−0,5 s, −0,1 s | +0,1 s, +0,5 s) y avisos de cámara.
Mírala corte a corte: ¿salta el sujeto, la dirección, la velocidad o la luz? Corrige y vuelve a renderizar; luego
envíalo con `SendUserFile`.

**8. Comentarios.** Cada comentario de la persona se convierte en una regla general en el archivo que dice
`uv run tm rules` (sus reglas), con *(<su nombre>, <proyecto>)*. Lo que solo vale para una foto concreta va a su descripción en el proyecto, no a las reglas.
Sin la app, además aplicas cada comentario al montaje y vuelves al paso que toque. Con la app, los cambios ya los
aplicaste con cada «Albert pide cambios…»: tras «Albert aprueba el borrador…» solo escribes las reglas, sin tocar el
montaje (ver «Borrador y Final» en `references/app.md`).

**9. Final.** Sin la app: cuando la persona da por bueno el borrador, `tm approve <slug> draft` y después
`tm render <slug> final --background` (1080p); avísale cuando termine y entrégalo con `SendUserFile`. Con la app
conectada, el final lo renderiza la app y la persona lo guarda en Fotos: tú no lo lanzas (ver «Borrador y Final» en `references/app.md`).
Después, el Repaso (ver «Repaso»).
Claude nunca escribe en Fotos.

Para probar otro estilo sin tocar el proyecto: `tm render <slug> draft --variant <nombre>` con otro `style` en una
copia del montaje.

Borrador y final los renderiza el motor nativo (`tm/native`: AVFoundation y Core Image, unas 6 veces más rápido que
Remotion y medido igual que él, que es la vista previa de la app). Si falla, tm lo rehace solo con Remotion y lo dice:
`aviso: El render nativo falló (…)` en su salida y `fallback` en `tm render-status`. Díselo a la persona con el porqué:
es un fallo del motor nativo que hay que arreglar. Para volver a Remotion del todo, `remotion` en el archivo `motor`
de la carpeta de Montajes (`~/Movies/Montajes/motor`).

## Cuándo preguntar y cuándo no

Pregunta solo lo que es suyo: tipo de vídeo, canción, selección dudosa, storyboard y dudas de contenido (¿quién es?,
¿cuál de estos dos momentos te importa?). Lo técnico (tramos, transiciones, color, duraciones) lo decides tú y, si es
relevante, lo dices en una línea. `tm status <slug>` resume en qué punto está un proyecto.

## Si algo del Mac falla

Si un comando no encuentra ffmpeg, la fototeca o Claude, o macOS le niega el permiso (Fotos, acceso total al disco):
`uv run tm doctor` dice qué falta y cómo arreglarlo, línea a línea. Explícaselo a la persona con sus palabras y con esos
pasos; lo que se instala lo hace `./setup.sh` (en el repo), que se puede repetir. Los permisos que dice son los de la
app, porque lo ejecutas desde ella.

## El nombre del montaje

- El slug es el id interno (carpeta, dirección de la app, tu sesión) y no cambia nunca. Lo que la persona lee es
  el nombre: `tm new … --title "…"` al crearlo, o `tm title <slug> -- "…"` después.
- **Cómo es:** de 2 a 4 palabras, sacado de lo que pidió y de lo que has encontrado, sin fechas ni «montaje de»:
  «Marruecos con amigos», «Cumple de Laia». Como mucho 40 caracteres.
- **Único:** tm rechaza un nombre que ya tiene otro montaje («Ya tienes un montaje con ese nombre»). Elige otro que lo
  distinga, no le pongas un número.
- Si la colección solo tiene ese montaje, la colección se llama igual.
- **Lo cambia la persona** en la app (un clic en el nombre). Te llega `kind="title"`: «Albert ha llamado al montaje «…».».
  Es su nombre: úsalo desde entonces y no lo cambies.

## Repaso

Con el montaje terminado, repasa lo aprendido para que el siguiente salga mejor. Cuándo:
- **Sin la app:** después de entregar el final (paso 9).
- **Con la app:** al terminar el paso 8 tras «Albert aprueba el borrador…».
- **`kind="repaso"`:** «Albert va a borrar este montaje. Antes, repasa lo aprendido…». La persona espera para
  borrarlo: sé breve.

Cómo:
1. **Repasa el montaje entero.** Lee sus comentarios (`tm draft <slug> --json`), lo que cambiaste y por qué, lo que
   costó (pasos repetidos, avisos del crítico, renders fallidos) y lo que la persona cambió por su cuenta.
2. **Propón pocas mejoras.** Solo lo que valga para otros montajes y no esté ya escrito. Cada propuesta es un `ask` en
   el paso `repaso` con el texto concreto: dónde va (sus reglas, el archivo de `uv run tm rules`; o esta skill, solo si
   `tm rules` da `references/editing-rules.md`, el Mac de quien mantiene el repo) y el texto tal cual.
   Las opciones son «Sí, escríbelo» y «No». Una pregunta cada vez: la siguiente, cuando conteste.
3. **Escribe solo lo que acepte**, tal como lo aceptó. En sus reglas (`uv run tm rules`), con *(<su nombre>, <proyecto>)*.
4. **Termina con `done` en el paso `repaso`**, también si no había nada que proponer. La app apunta así que el repaso
   está hecho y no vuelve a ofrecerlo.
