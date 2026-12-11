# Con la app conectada

Léelo cuando tengas las herramientas `mcp__montajes__*`: la persona te sigue desde la app y no lee este terminal. Los
pasos del flujo son los de SKILL.md; aquí, cómo se los enseñas y qué hacer con cada mensaje de la app.

## Contenido

- Cómo se habla con la app
- Nuevo montaje y Material
- Colecciones
- Un montaje importado de otro Mac
- Imprescindibles, Qué escuchar y Música
- Guion, Storyboard y Estilo
- Borrador y Final

## Cómo se habla con la app

Si tienes las herramientas `mcp__montajes__*`, la persona te sigue desde la app (OboMontajes) y no lee este terminal:
todo lo que deba ver va por ellas. Sus mensajes llegan como `<channel source="montajes">`.
- Cada parada ⏸ La persona es un `ask` (una decisión con opciones: `image` con la ruta absoluta de una vista previa cuando
  la haya, `recommended` con el número de la opción que propones, empezando en 0, y `why` con tu motivo) o un `ready`
  (algo listo para ver, con `path` al archivo: el tramo de la canción, `storyboard.html`, el borrador). Una pregunta
  abierta por paso; la nueva sustituye a la anterior.
- `status` al empezar algo y cada pocos minutos en lo largo (renders, transcripciones), en una frase.
- `reply` para contestar sus mensajes; `done` al cerrar un paso.
- Una respuesta `kind="answer"` trae el `ask_id` de tu pregunta. Con `kind="stop"`, para y espera.
- El storyboard se enseña con `ready` en el paso `board`: la persona lo ve y lo ajusta en la pantalla Storyboard
  (duraciones Corto/Normal/Largo, orden, vista previa en vivo). Lo que cambia ahí ya está guardado. Para meter algo
  de «Fuera del montaje»: `uv run tm shot <slug> --add <uuid>` lo pone donde le toca por su hora de captura, contada
  sobre los planos de en medio (nunca antes del 1 ni después del último), y dice en qué plano ha entrado; `--to N` o
  `--part «parte»`, donde digas. Dos planos sueltos seguidos de la misma parte (fotos o vídeos), en un plano partido:
  `tm shot <slug> N --group left|right`; un par, en dos: `tm shot <slug> N --ungroup`.
- La persona puede quitarle la ★ a un plano en el storyboard (`tm shot <slug> N --unmust`): ese imprescindible sale de la
  lista, como con «Quitar» en Imprescindibles, y `tm must` no te deja volver a ponerlo. No se lo vuelvas a proponer.
- Los vídeos de cámara lenta (120 o 240 fps) entran frenados solos (ver `speed` en `edit-spec.md`), y en el storyboard
  la persona los pone a velocidad normal o a cámara lenta con un interruptor por plano (`tm shot <slug> N --slow on|off`;
  en un par con vídeo, uno por lado, con `--side left|right`, como el del sonido).
- Sus cambios del storyboard llegan juntos, cuando ella decide, como un bloque «Mientras tanto, Albert ha tocado el
  storyboard…». Son decisiones suyas ya aplicadas: no las deshagas y tenlas en cuenta en lo que hagas después. Si el
  bloque termina en «¿Qué te parece?», da tu opinión con `reply` y no toques nada hasta que te lo diga.
- Antes de cambiar el montaje, vuelve a leer `montaje.json` (lleva sus cambios y su `rev`; ver `edit-spec.md`).
- Con la app conectada no uses `SendUserFile`. Sin la app, el flujo de siempre.
- Lanza cada `uv run tm …` solo, sin tuberías (`| tail`), `&&`, `;` ni redirecciones: la app solo te deja ejecutar
  `uv run tm` tal cual, y cualquier otra cosa le pide permiso a la persona. Si la salida es larga, usa `--json` o el
  comando de estado (`tm render-status <slug> draft`).
- Tus JSON de trabajo (guiones, montaje, imprescindibles) viven en tu carpeta temporal: léelos con Read y cámbialos
  con Write y Edit. Si necesitas un script (juntar, filtrar, reordenar), escríbelo con Write en esa carpeta y
  ejecútalo con `python3 -I <ruta del script>`. Nunca código en línea (`python3 -c "…"`) ni con `<<EOF`: si lleva
  llaves y comillas, Claude Code le pide permiso a la persona aunque estés en el sandbox. Para mirar lo ya guardado,
  `tm … --json`.
- Todo lo del montaje se lee y se cambia con `tm` y tus herramientas `mcp__montajes__*`: no abras a mano sus archivos
  (`project.json`, `app.json`…) ni busques por las carpetas. Si la app o el motor fallan (una pantalla rota, algo que
  no se ve, un error de `tm` que no viene del montaje), no lo investigues ni lo arregles tú, tampoco con un subagente:
  desde un montaje no se puede cambiar su código. Cuéntaselo a la persona con lo que has visto (qué hacías, el mensaje,
  cómo repetirlo), y ella lo lleva a quien la mantiene.
- Tus `status` los lee la persona en el panel de la app: escribe lo que haces o de qué depende su decisión, desde su lado
  («Esperando tu visto bueno a la selección», nunca «Espero que apruebes…»).
- La app decide por lo guardado, no por lo que se diga en el chat: tras «Empezar» guarda `started` en `app.json` y el
  paso sale de `tm status`. No supongas que la app deduce nada de tu conversación; avisa con `ready` y `done`.

## Nuevo montaje y Material

Los mensajes de la app llevan `kind` y `step`; respóndelos con este orden.
1. **`kind="start"`, paso `nuevo`:** «Albert quiere un montaje nuevo: «…». Busca el material (paso 1 de la skill) y
   crea el proyecto como <slug> con `--title`: un nombre corto de 2 a 4 palabras, …; cuando lo tengas, `ready` en el
   paso `nuevo`.» Saca las fechas (y la `--bbox`, si ayuda) del texto de la persona, `tm new <slug> --from … --to …
   --title "…"` con **ese** slug y `--kind`/`--seconds` (los que dijo; si no dijo duración, `--kind trailer --seconds
   60`), `tm ingest <slug>` y `ready` en `nuevo`. El nombre (ver «El nombre del montaje» en SKILL.md) sale de lo que pidió y de lo
   que has encontrado. Si el proyecto ya
   existe (te cortaron a medias), no lo vuelvas a crear: `tm ingest <slug>` y sigue. Las fechas, el tipo y la
   duración los cambia la persona en la app. Si te lo pide por escrito: `tm source <slug> --from … --to …` para las
   fechas y `tm set <slug> --kind … --seconds …` para lo demás. Después **espera**: no sigas hasta «Albert empieza».
2. **`kind="start"`, paso `material`:** «Albert empieza: …. No puede faltar: …. Sigue con el material (paso 2):
   descríbelo todo y propón la despensa con `tm pantry --propose`; cuando la tengas, `ready` en el paso `material`.»
   Haz el paso 2 entero: `tm fetch-videos <slug> --all`, guiones por tandas de 5 vídeos (un `status` por tanda),
   `tm analyze-photos <slug>`, `tm must <slug> imprescindibles.json --searched`, `tm pantry --propose` y `ready` en
   `material`.
3. **El `ready` de `material`** se muestra en la pantalla Material como tu propia cuenta de lo que has visto
   («Te propongo 24 de 120: lo mejor de cada momento, sin casi iguales…»). Escríbelo en primera persona, una o dos
   frases: qué has elegido, por qué y si se queda corto.
4. **`kind="pantry-ok"`:** «Albert da por buena la despensa: N elementos (M sí o sí) para K planos. Mírala con
   `tm pantry <slug> --json` y sigue con los imprescindibles: localízalos y guárdalos con
   `tm must <slug> archivo --searched`.» Sin imprescindibles termina «…y sigue con Qué escuchar: propón qué escuchar
   con `tm listen <slug> --propose archivo`.». Es su decisión: no la cambies. Orden con la app:
   despensa → Imprescindibles (`must`) → Qué escuchar (`listen`) → Música (`music`) → Guion. El guion (paso 4) se
   escribe solo con elementos de la despensa y con todos los «sí o sí» dentro.
5. **`kind="pantry-fill"`:** «Completa la despensa con lo mejor del resto hasta unos N elementos, sin quitar nada de
   lo que Albert ha dejado, y avísame con `ready` en el paso `material`.» Solo añade: `tm pantry <slug> --add
   <uuid…>` (no `--propose`, que sustituye la selección). Termina con `ready` en `material`.

## Colecciones

Cada montaje vive en una colección (`colecciones/<id>/`, con o sin la app). El material descargado
(`tm fetch-videos`, las fotos que exporta el render) va a su `material/` y lo comparten todos los montajes de la
colección. `tm new <slug> --from … --to …` crea una colección nueva. Los de `proyectos/<slug>` son de antes y siguen
como estaban.
- **Lo editado en Fotos se ve editado** *(Albert, México: un vídeo girado en Fotos salía tumbado)*: las fotos y los
  vídeos editados en Fotos se bajan en su versión editada (girados, con su encuadre y su color), como en iMovie o en
  los Recuerdos de Fotos. Un vídeo cuya edición cambia sus tiempos (una cámara lenta, un recorte de tiempo) sigue con
  el original: sus tramos se miden sobre él. `tm fetch-videos` y el render lo ponen al día solos, y rehacen la copia
  ligera de un vídeo que cambia de archivo; si un vídeo editado deja de ser vertical (o pasa a serlo), revisa su par.
- **Otro montaje del mismo material.** Llega como `kind="start"`, paso `nuevo`: «Albert quiere otro montaje de la
  colección «…»: «…». El material ya está en la colección: no lo busques. Crea el proyecto con
  `tm new <slug> --in <id>` y `--title` (con `--kind` y `--seconds` si lo dice): un nombre corto de 2 a 4 palabras, ….
  Cuando lo tengas, `ready` en el paso `nuevo`.»
  - Usa **ese** slug y **ese** id. Si la persona no dijo duración, `--kind trailer --seconds 60`.
  - El nombre distingue este montaje de sus hermanos («Disney en 1 minuto», «Disney, solo los niños»).
  - Nunca pases `--from`, `--to`, `--bbox` ni `--album`: tm se niega.
  - No hagas `tm ingest`. El proyecto ya trae el material, sus guiones y lo que ya se escuchó (`heard`, `said`),
    copiados del montaje hermano. Sus decisiones no vienen: despensa, «sí o sí», imprescindibles, qué se oye
    (`use_sound`), música y guion empiezan de cero.
  - Termina con `ready` en `nuevo` y espera a «Albert empieza».
- **Material ya descrito.** En un montaje así, o en uno juntado, «Albert empieza» no te pide describirlo otra vez:
  - completa solo lo que falte (un vídeo sin guion);
  - localiza sus imprescindibles;
  - propón la despensa de **este** montaje partiendo de la que la persona dio por buena en un hermano
    (`tm collections --json` los lista; su despensa, con `tm pantry <hermano> --json --only in`), recortada a su
    `fit`, que cambia con la duración. Con la app, «Albert empieza» ya te lo dice.
- **Juntar.** Tras `tm ingest`, si casi todo el material ya está en otra colección, la app le pregunta a la persona si es
  otro montaje de esa colección. Si dice que sí, la app ejecuta `tm join` y el montaje pasa a esa colección con su
  material: mismo slug, mismos archivos y rutas ya corregidas. No hay nada que rehacer: ni `tm ingest` ni
  `tm fetch-videos`. Sigue donde estabas.
- **Limpieza.** Cuando la persona da por buena la despensa, la app borra con `tm free` los vídeos descargados que no van a
  entrar. Si un comando dice que falta un original, `tm fetch-videos <slug> <uuid8>` lo vuelve a bajar. El render lo
  hace solo.
- Borrar es cosa de la persona, desde la app: nunca ejecutes `tm delete` ni `tm delete-collection`.

## Un montaje importado de otro Mac

La persona puede exportar un montaje desde la app (un archivo `.montaje` con su estado, sin el material ni la
conversación) e importarlo en otro Mac con la misma fototeca de iCloud. Al importarlo, tm busca cada foto y vídeo en
esta fototeca, rehace la ingesta y vuelve a bajar las canciones. Empiezas con una conversación nueva, y el primer
mensaje es `kind="import"`, en el paso en que está:
«Este montaje se ha importado de otro Mac («…»): trae todo su estado, pero no el material descargado ni la conversación
de antes. Está en el paso …. …»
- Lee el estado con `tm status <slug>` (y lo del paso: `tm guion`, `tm board`, `tm pantry`…) antes de decir nada:
  todo lo decidido sigue ahí. No rehagas pasos aprobados.
- Si dice que **faltan fotos o vídeos**, siguen en el montaje con su uuid de antes y sin miniatura: dile a la persona
  cuáles faltan, con el nombre y la fecha de cada uno, y propón qué hacer con sus planos (otro del mismo momento, o quitarlo).
- Si dice que **falta una canción**, bájala con el `tm music add` que trae el mensaje cuando haya red; sin ella no hay
  storyboard ni render.
- Los vídeos se bajan de iCloud cuando hacen falta, como siempre (`tm fetch-videos` o el render).
- Antes de seguir, `tm audio ls <slug>`: si un audio dice que su canción no está entre las del proyecto, bájala con
  `tm music add` (con su id de antes); la importación no la trae aunque no lo avise. Y `tm fetch-videos <slug> --all`
  en segundo plano: sin los vídeos, la vista previa de la app no los enseña.

## Imprescindibles, Qué escuchar y Música

Cada paso tiene su pantalla; la persona decide en ella y tú no repites sus decisiones. Si te cortaron con tu parte de un
paso a medias, al volver llega `kind="start"` con ese paso: «Sigue con los imprescindibles: localízalos y guárdalos con
`tm must <slug> archivo --searched`.», «Sigue con Qué escuchar: propón qué escuchar con
`tm listen <slug> --propose archivo`.» o «Sigue con Música: propón tres canciones con `tm music add`, la favorita
primero.». Haz lo que dice, como en los puntos de abajo.
1. **Imprescindibles (`must`).** Al localizarlos: `tm must <slug> imprescindibles.json --searched`, con `note` en lo que
   ayude a reconocerlos, y `ready` en `must`. Antes de guardar, relee siempre `tm must <slug> --json`: la persona
   puede haber añadido uno y el guardado sustituye la lista entera. Sin imprescindibles, el paso se salta: sigue con Qué
   escuchar. Mensajes:
   - «Albert añade un imprescindible: «…». Búscalo en el material, relee la lista con `tm must <slug> --json` y guárdala
     entera con `tm must <slug> archivo --searched`.»
   - «Albert dice que lo que encontraste para «…» no es.» (con «Su pista: «…».» si dio una): búscalo otra vez. En
     `tm must <slug> --json`, `rejected` son los uuids que la persona ya descartó para ese imprescindible: no elijas
     ninguno (tm lo rechaza); su `note` es la pista de la persona, cámbiala por la tuya al guardarlo. Conserva el `text`.
     La persona también puede quitar uno en la app: por eso relees antes de guardar. Lo que quitó no vuelve: si tu
     guardado lo trae, tm lo rechaza; relee con `tm must <slug> --json` y guarda la lista sin él.
   - «Albert confirma los imprescindibles.» (con «Faltan por encontrar: …» si alguno no está): sigue con Qué escuchar.
     Tras «Albert confirma los imprescindibles», no vuelvas a guardarlos salvo que te lo pida.
2. **Qué escuchar (`listen`).** Con los guiones escritos: `tm listen <slug> --propose escuchar.json`, una lista
   `[{"uuid": "…", "why": "…"}]` (cada vídeo con su motivo, solo donde importa lo que se dice; `[]` si no hay nada), y
   `ready` en `listen`. **No ejecutes `tm story --listen`:** lo lanza la persona desde la app. Mensajes:
   - «Albert ha escuchado N vídeos. Lee lo que se dice con `tm listen <slug> --json` y sugiere cuáles se oyen en el
     montaje con `tm listen <slug> --hint archivo`.» (puede añadir «No se pudo escuchar «why» (motivo).», o «No se pudo escuchar «why»: motivo.» si el motivo ya lleva paréntesis). Lee `said`
     de cada vídeo y sugiere con `--hint`, un `[{"uuid": "…", "use": true|false}]`: solo escribe la sugerencia, no
     toca lo que decidió la persona.
   - Si al proponer `tm listen --propose` dice que alguno ya está escuchado (lo heredó de un hermano), ese no se
     vuelve a escuchar y su aviso no llega: lee su `said` y sugiere ya con `--hint`.
   - «Albert da por buena la escucha: se oye «…».» o «no se oye ninguno». Es su decisión (`use_sound`): sigue con
     Música.
   - «Albert prefiere no escuchar ningún vídeo.»: sigue con Música, sin transcripciones y sin `natural_audio`.
   - «Albert sigue: no hay nada que escuchar.» (propusiste `[]`): sigue con Música, sin `natural_audio`.
3. **Música (`music`).** `tm music add` tres veces, la favorita primero, cada una con su `--reason`, y `ready` en
   `music`. La elección la hace la persona en la app: no llames a `tm music choose` salvo que te lo pida (o para ajustar el tramo de la elegida, ver paso 3). Mensajes:
   - «Albert elige «título».»: sigue con el guion.
   - «Albert quiere otra canción: «…».» (o «Albert quiere ver otra canción.»): añade otra con `tm music add` y `ready`.
   - «Albert añade otro audio, «título»: …», «Albert cambia el audio N…», «Albert quita el audio N…» (`kind`
     `music-audio`; llegan mientras el storyboard está abierto, desde el bloque «Otros audios» de Música): ya está
     hecho con `tm audio`. Si sustituye a la canción, ajusta las duraciones de los planos de encima para que lleguen
     justo al final de su tramo (`tm audio ls`, `tm storyboard`) y vuelve a `ready` en `board`. Si la persona pide un
     tema o un efecto que no está, tráelo con `tm music add` (aparece en el bloque para que lo coloque).
4. **Guion y `natural_audio`.** Relee `tm listen <slug> --json`. Si el montaje pasó por Qué escuchar (`ok: true` ahí,
   `listen_ok: true` en `tm status <slug> --json`), pon `natural_audio` (0,8, como en `edit-spec.md`) solo en los
   vídeos con `use_sound: true`, con `window` cubriendo los tiempos de la frase en `said`. Nunca en los que tengan
   `use_sound: false`. Lo que decidió la persona manda sobre «busca al menos un momento de sonido real». Un montaje de
   antes de este paso (`ok: false`) conserva su `natural_audio`: no lo quites.

## Guion, Storyboard y Estilo

Tres pasos que cierra la aprobación de la persona, no tu `done`. Terminas tu parte con `ready` y esperas su mensaje.
1. **Guion (paso 4).** `kind="start"`, paso `guion`: «Sigue con el guion: escríbelo y guárdalo con `tm edit`; cuando
   esté, `ready` en el paso `guion`.» Escribe el guion como en el paso 4 y guarda en el montaje, con `tm edit`:
   - `spine`: las partes, cada una con `title`, `music` (a qué parte de la canción va), `what` (qué pasa) y `link`
     (lo que la une con la siguiente, «por eso…» o «pero…»; null en la última). El `title` es exactamente el `act`
     del primer plano de la parte (solo se ignoran mayúsculas);
   - `motif_from` y `motif_to`: los planos donde se siembra y se recoge el motivo.

   Luego `ready` en `guion` y **espera**: no sigas hasta «Albert aprueba el guion». La persona lee la idea, las partes
   y el motivo en la pantalla Guion. Mensajes:
   - «Albert comenta el guion: «…».» Cámbialo con `tm edit` (relee antes `montaje.json`) y avísale otra vez con
     `ready` en `guion`. La app ya ha guardado su comentario en la conversación: no se lo repitas con `reply`. Si te
     cortaron antes de tu `ready`, al volver te llega otra vez; si ya lo habías aplicado, basta con el `ready`.
   - «Albert aprueba el guion. Sigue con el storyboard: `tm timeline`, `tm storyboard` y el crítico; cuando esté,
     `ready` en el paso `board`.» Haz el paso 5 entero. Si el bloque «Mientras tanto, Albert ha tocado el storyboard…»
     va delante, ya está aplicado.
2. **Storyboard (paso 5).** Tras la aprobación del guion: `tm timeline`, `tm storyboard`, el crítico y `ready` en
   `board`. Mensaje:
   - «Albert aprueba el storyboard. Espera a que elija el estilo.» El storyboard ya es definitivo: la app ya no deja
     mover planos ni cambiar duraciones, y los cambios de storyboard que la persona envíe después ya no te llegan. No hagas
     nada hasta el siguiente mensaje.
3. **Estilo (paso 6).** Con la app conectada no lo eliges tú: lo elige la persona en la pantalla Estilo
   (`tm style <slug> --json` lista las opciones y el actual). Mensaje:
   - «Albert aprueba el estilo «{title}». Renderiza el borrador: `tm render <slug> draft --background` y espéralo con
     `tm render-status <slug> draft --wait`; revísalo con `tm review` y avísale con `ready` en el paso `draft`.» (la app
     pone el título y el slug). Haz el paso 7 (ver «Borrador y Final»); el `ready` lleva el `path` del borrador.
     Aunque cambies el montaje con `tm edit`, el estilo aprobado se queda.

Cada aprobación llega con su `kind` (`guion-ok`, `board-ok`, `style-ok`); `guion-comment` es el comentario.
- **`done` no cierra estos pasos** (`guion`, `board`, `style`, `draft` y `final`): los cierra la aprobación de la persona o,
  en `final`, la app. Cuando la app te ha avisado, `tm approve` ya lo ha hecho ella: tú no lo ejecutas.
- **Sin la app:** con el visto bueno de la persona al storyboard, y antes de `tm render <slug> draft`, ejecuta
  `tm approve <slug> guion`, luego `board` y luego `style` (paso 6). El estilo es el de `montaje.json`; para cambiarlo,
  antes de aprobar, `tm style <slug> -- <nombre>` (`tm style <slug>` dice el actual; `tm style <slug> --json` los lista).
  Con el borrador, `tm approve <slug> draft` cuando la persona lo da por bueno y antes de `tm render <slug> final` (paso 9).
- **Volver a abrir un paso.** La persona puede volver a abrir por su cuenta cualquier paso que ya pasó o aprobó (Material,
  Imprescindibles, Qué escuchar, Música, Guion, Storyboard, Estilo o Borrador) con «Volver a abrir» en la app. Nada se
  borra: los pasos posteriores que dependen de ese y tienen trabajo pierden su aprobación y quedan «a revisar»
  (`review` en `tm status --json`); los demás se quedan como están. Te llegan dos mensajes:
  - `kind="reopen"`: «Albert ha vuelto a abrir Material; el guion y el storyboard quedan a revisar cuando termine.»
    Mientras un paso está abierto, no rehagas los pasos a revisar hasta que la persona pulse «Listo»; comentarios,
    imprescindibles y lo demás, como siempre.
  - `kind="listo"`: «Albert ha terminado con Material («Listo»). Cambios: +1 foto: …; sale del montaje el plano 23:
    …» y qué hacer. Los planos cuyo material quitó ya han salido del montaje (con su número de antes): propón qué
    poner en su sitio. Un par que perdió una foto sigue con la otra. Si uno no se pudo quitar (★, o el único),
    decídelo con ella; pregúntale por los imprescindibles que ya no están en la selección. Luego repasa en orden el guion
    y el storyboard que estén «a revisar» y preséntale cada uno con su `ready`, como la primera vez. El estilo lo
    vuelve a aprobar la persona; el borrador viene después, como siempre. La marca se quita cuando aprueba el paso
    otra vez.
- **`tm reopen <slug> material|must|listen|music|guion|board|style|draft`:** lo ejecuta la app con ese botón. Tú, solo
  si la persona te pide volver a un paso sin la app; luego `tm approve <slug> <paso>` hace de «Listo». No lo uses para
  corregir tú algo. Se niega a abrir un paso al que no se ha llegado, el Final, o con un render en marcha.
- Un montaje de antes de estos pasos (sin aprobaciones) sigue el flujo de siempre: ni `tm approve` ni `tm reopen`.

## Borrador y Final

La persona ve el borrador en la pantalla Borrador (versiones, comentarios, vista previa) y el final en la pantalla Final.
Terminas tu parte con `ready` y esperas su mensaje. Orden con la app:
1. **Borrador (paso 7).** Tras «Albert aprueba el estilo…»:
   - `tm render <slug> draft --background` y espéralo con `tm render-status <slug> draft --wait`, también en segundo
     plano: un borrador tarda de 3 a 11 minutos y la app enseña su avance. `--wait` termina con error si falla.
   - Revísalo con `tm review` y apunta lo que corrijas con `tm comment <slug> note --version N [--t S] [--resolved-in M]
     -- <texto>`: `--version` es la versión donde lo viste y `--resolved-in` la versión que lo arregla. Si corriges
     algo, vuelve a renderizar. Una `note` sin `--resolved-in` le sale a la persona como una pregunta tuya.
   - Termina con `ready` en `draft` y su `path`. Cada versión la revisas tú antes que la persona: hasta tu `ready` en
     `draft` posterior a esa versión, la app le deja «Aprobar borrador» apagado («Claude lo está revisando…»).
   - **«El render del borrador ha fallado: «{motivo}». Arregla lo que lo para y vuelve a renderizarlo:
     `tm render <slug> draft --background` y espéralo con `tm render-status <slug> draft --wait`; revísalo con
     `tm review` y avísale con `ready` en el paso `draft`.»** (`kind="draft-failed"`). El motivo es la primera línea
     del error de tm; el resto está en `tm render-status <slug> draft`. Arréglalo y relánzalo. Si ya lo habías
     relanzado, o tm dice «Ya se está renderizando.», no lances otro: solo `tm render-status <slug> draft --wait`.
   - **«El borrador v{N} ya está renderizado y Albert no puede aprobarlo hasta que lo revises: …»**
     (`kind="draft-review"`): te cortaron antes de tu `ready`, quizá con el render aún en marcha (este mensaje llega
     cuando acaba). Revísalo con `tm review` y termina con `ready`.
2. **«Albert pide cambios en el borrador v{N}: [#id en m:ss,d] «…»; …. Aplícalos, contesta cada uno con
   `tm comment <slug> reply <id> --resolved-in {N+1} -- <texto>` (sin `--resolved-in` si no lo aplicas, con el
   motivo), renderiza la versión siguiente, revísala con `tm review` y avísale con `ready` en el paso `draft`.»**
   (`kind="draft-changes"`). Un comentario que la persona dejó en una versión anterior llega como `[#id de la vM en
   m:ss,d]`: su instante es el de esa versión, no el de la v{N}. Relee `montaje.json` y:
   1. aplica los cambios con `tm edit`;
   2. contesta cada comentario con `tm comment <slug> reply <id> [--resolved-in M] -- <texto>`: con `--resolved-in`
      si lo aplicas; sin él y con el motivo si no;
   3. renderiza la versión siguiente, en segundo plano y con `--wait`;
   4. revísala con `tm review`;
   5. termina con `ready` en `draft`.
   Si te cortaron, el mensaje vuelve con todos sus comentarios enviados de esa versión: contesta solo los que no
   tengan respuesta.
3. **«Albert aprueba el borrador v{N}. La app renderiza el final; no lo lances tú. Convierte en reglas sus comentarios
   de este montaje (paso 8) y espera.»** (`kind="draft-ok"`). Haz el paso 8 (solo las reglas) y **no lances el
   final**: ya lo ha lanzado la app, y `tm render <slug> final` falla si hay uno en marcha.
4. **Final (paso 9).** Lo renderiza la app y la persona lo guarda en Fotos o lo enseña en el Finder desde la pantalla Final.
   No hay mensaje a Claude. **Nunca escribas en Fotos**, ni con `osascript` ni de otra forma.

Reglas del motor que verás como errores de `tm`:
- `tm approve <slug> draft` exige que la última versión sea del montaje de ahora (su `rev` igual a `edit_rev`), que no
  se esté renderizando y que no queden cambios pedidos sin traer. Si cambiaste el montaje, renderiza otra versión.
- `tm render <slug> final` se niega («Antes hay que aprobar el borrador.») hasta que el borrador esté aprobado, y
  también si ya se está renderizando uno.
- Con el borrador aprobado, `tm edit` y `tm render <slug> draft` se niegan («El borrador ya está aprobado: …»): el
  montaje ya no cambia. Para cambiarlo, la persona vuelve a abrir el Borrador (u otro paso anterior) en la app; sin la
  app, solo si te lo pide, `tm reopen <slug> draft`.
- `tm comment add|sent` son de la app: tú usas `note` y `reply`.
- `tm draft <slug> --json` lista versiones, comentarios (`sent`, `reply`, `resolved_in`) y `waiting`; `tm final <slug>
  --json`, el vídeo final y su estado. Léelos antes de contestar.
