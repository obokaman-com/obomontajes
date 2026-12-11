# El montaje en JSON (EditSpec) y cómo lo interpreta el motor

Lo que se escribe en `montaje.json` y se guarda con `tm edit <slug> montaje.json`. El archivo del proyecto está en
`~/Movies/Montajes/proyectos/<slug>/montaje.json`. Los uuid pueden ir abreviados a sus 8 primeros caracteres.

La persona también cambia el montaje desde la app (duraciones, orden), y el motor reescribe entonces el `montaje.json` del
proyecto con su versión y un campo `"rev"`. Antes de tocarlo, léelo de nuevo; no quites ni cambies `rev`. Si
`tm edit` sale con código 2 («Albert ha cambiado el storyboard desde tu versión…» o «Falta "rev"…»), vuelve a leer
`montaje.json` y aplica tus cambios sobre esa versión; `--force` solo si la persona lo pide.

## Contenido
- Guiones, imprescindibles y despensa (`guiones.json`, `imprescindibles.json`, `despensa.json`)
- Ejemplo
- Campos del montaje
- Campos de cada plano
- Cómo reparte el motor el tiempo
- Otros audios
- Final con silencio y tarjeta («post-créditos»)
- Fotos verticales, pares y recorte (y montajes verticales)
- Sonido real y golpes

## Guiones e imprescindibles

`guiones.json` (se guarda con `tm story <slug> guiones.json`; volver a guardarlo sustituye el guion de esos elementos; se mezcla por uuid, así que puedes guardarlo por tandas, un
`guiones.json` por cada grupo de vídeos):

```json
{
  "1A2B3C4D": [
    {"start": 0, "end": 6, "text": "despega desde la arena, piloto en cuadro", "avoid": true},
    {"start": 6, "end": 18, "text": "sale de la cala y se abre al mar, vuelo fluido", "star": true},
    {"start": 18, "end": 30, "text": "vuelta sobre el grupo en el agua"}
  ],
  "5E6F7A8B": "Las dos primas riendo en la toalla, luz de tarde lateral, nítida"
}
```

- Clave: uuid o sus 8 primeros caracteres. Valor: lista de tramos (vídeo) o una línea de texto (foto).
- `star: true` marca el momento estrella; `avoid: true` marca un **defecto** (piloto, golpe o tirón de cámara, cámara
  que cae, tiempo muerto). Cualquier tramo con `avoid` se avisa si un plano lo pisa, así que no lo uses para
  notas: escribe la nota en `text`.
- `tm storyboard` avisa si un plano no llega a ningún tramo `star` de su vídeo. Si usas a propósito otro tramo bueno,
  márcalo también como `star`.

`imprescindibles.json` (se guarda con `tm must <slug> imprescindibles.json --searched`), lo que la persona pidió sí o sí:
`[{"text": "el salto desde la roca", "uuid": "3F4A5B6C", "window": [3.5, 9.0]}]`. Sin `uuid`, se avisa como «sin
localizar»; con `uuid`, se avisa si ningún plano lo usa (o no toca su `window`).

`despensa.json` (se propone con `tm pantry <slug> --propose despensa.json`), el material entre el que se monta:
`{"in": ["1A2B3C4D", "5E6F7A8B"], "sure": ["3F4A5B6C"]}`. Lo que no está en `in` queda fuera; `sure` es «sí o sí» (y
queda dentro); los «sí o sí» que la persona ya había marcado se conservan. Proponer quita su aprobación. Cuántos
caben: `fit` en `tm pantry <slug> --json`; propón unas 3 veces `fit`, lo mejor de cada momento y sin casi iguales.
Para completar sin tocar lo de la persona: `--add`; para marcar: `--sure`/`--unsure`; `--remove` saca. El montaje usa solo
la despensa, con todos los «sí o sí».

## Ejemplo

```json
{
  "style": "epic-trailer",
  "lengths": "steps",
  "opening": "title",
  "title": "Menorca", "subtitle": "agosto de 2026",
  "idea": "Tres días de playa con los primos: del primer chapuzón con miedo al último salto sin pensarlo.",
  "motif": "el niño en la roca: no se atreve (plano 3) y salta (plano 14)",
  "motif_from": "5E6F7A8B", "motif_to": "3F4A5B6C",
  "spine": [
    {"title": "La isla", "music": "Parte tranquila", "what": "llegamos y el niño no se atreve a saltar de la roca",
     "link": "pero el último día"},
    {"title": "El salto", "music": "El golpe", "what": "salta sin pensarlo", "link": null}
  ],
  "items": [
    {"uuid": "1A2B3C4D", "window": [12.0, 24.0], "bars": 3, "act": "La isla", "shot": "aéreo",
     "why": "gancho: el dron sale de la cala y se abre al mar; el título va encima"},
    {"uuid": "5E6F7A8B", "bars": 2, "shot": "retrato", "why": "las caras del viaje", "pair_with": "9C0D1E2F"},
    {"uuid": "3F4A5B6C", "window": [3.5, 9.0], "bars": 2, "emphasis": "hero", "act": "El salto",
     "shot": "medio", "why": "el salto, justo en el golpe de la música"},
    {"uuid": "7D8E9F0A", "window": [41.0, 46.0], "bars": 1, "natural_audio": 0.8, "shot": "primer plano",
     "why": "la risa al salir del agua, con su sonido"}
  ]
}
```

## Campos del montaje

| Campo | Qué es |
|---|---|
| `style` | `epic-trailer` (épico, golpes de zoom), `ritmo` (rápido, tipo app), `calido` (sereno, fundidos). Aprobado el estilo, `tm edit` conserva el guardado (y lo dice) aunque tu `montaje.json` traiga otro. Antes de aprobarlo se cambia con `tm style <slug> -- <nombre>` |
| `opening` | `title`: título y subtítulo sobre el primer plano, hasta el primer compás tras ~3 s. Cualquier otro valor (`best_shot`, `natural_sound`): el título va al final |
| `title`, `subtitle` | textos del título |
| `idea` | la historia en una línea y la emoción que deja |
| `motif` | qué se siembra al principio y dónde se recoge al final |
| `spine` | la espina: lista de partes `{"title", "music", "what", "link"}`. `title` es el `act` del plano que abre la parte, escrito igual (solo se ignoran mayúsculas): de ahí sale su miniatura; `music`, la parte de la canción («Parte tranquila», «Subida», «El golpe», «Final»); `what`, qué pasa; `link`, lo que la une con la siguiente («por eso…», «pero…»); null en la última. La app la muestra en Guion |
| `motif_from`, `motif_to` | uuid (o sus 8 primeros caracteres) del plano donde se siembra el motivo y del que lo recoge; tienen que ser planos del montaje. La app los enseña junto a `motif` |
| `items` | los planos, en el orden en que se verán |
| `lengths` | `"steps"`: cada plano dura Corto, Normal o Largo (ver «Duraciones fijas»). Es lo normal en un montaje nuevo |
| `rev` | versión que pone el motor; no la toques (ver arriba) |
| (otros audios) | no van en `montaje.json`: se guardan en el proyecto con `tm audio` y `tm edit` no los toca (ver «Otros audios») |

## Campos de cada plano

| Campo | Qué es |
|---|---|
| `uuid` | foto o vídeo del proyecto |
| `window` | solo vídeos: `[inicio, fin]` en segundos del clip. El plano **empieza en `inicio`** y dura lo que le toque, como mucho hasta `fin`. Si el momento bueno está al final de un tramo largo, adelanta `inicio`: no basta con alargar `fin`. En montajes de duración fija, `window` es el núcleo: si el plano necesita más, el motor lo amplía por los tramos vecinos sin `avoid` antes de frenarlo o congelarlo. Marca `avoid` en lo que no deba entrar nunca. |
| `bars` | con `lengths: "steps"`: 1, 2 o 3 = Corto, Normal o Largo (obligatorio en cada plano). En un montaje de antes sin `lengths`: compases fijos. Tiene que caber en el `window` más los tramos limpios (sin `avoid`) de alrededor |
| `emphasis` | `"hero"`: el plano estrella, que empieza en el primer compás de la parte intensa (el golpe) |
| `pair_with` | otra vertical, foto o vídeo, que se ve al lado (pantalla partida; en un montaje vertical, otra horizontal, debajo: «izquierda» es arriba y «derecha», abajo). La izquierda es el plano (`uuid`, con su `window`, `speed` y `frame`); la derecha, `pair_with`, con los suyos (abajo). Cada lado de vídeo va como un plano de vídeo suelto, sin moverse (el zoom suave es de las fotos): su tramo, su velocidad y su cámara lenta automática (también al entrar nuevo, cada lado por su cuenta). El par dura lo que dé su vídeo más largo, y el que se acaba antes se queda quieto en su último fotograma. Sin `ramp`: `tm edit` lo rechaza |
| `pair_window`, `pair_speed`, `pair_frame` | el vídeo de la derecha de un par, como `window`, `speed` y `frame` del de la izquierda |
| `pair_sound` | en un par, `true`: el sonido (`natural_audio`) es el del vídeo de la derecha; sin él, el de la izquierda. Suena como mucho un lado, y solo si es un vídeo. Sin `natural_audio`, mudo (así entra) |
| `natural_audio` | 0–1: se oye el sonido real del clip, llevado a nivel de voz, a ese volumen. La música baja 12 dB solo mientras el clip suena, con cualquier volumen mayor que 0: una voz sobre el ambiente, lo que sobresale 6 dB del fondo del propio clip; un sonido que llena el plano (el mar, una cascada, una ovación), todo el plano. El sonido del clip entra y sale con un fundido de igual potencia de 0,5 s (un cuarto de lo que suena si el plano es más corto), nunca en seco, y la música se cruza con él: baja mientras el clip entra y vuelve mientras se va, sin hueco antes del plano ni después. Dentro del plano empieza a bajar 0,5 s antes de lo que suena, aguanta pausas de menos de 1 s y vuelve en 0,5 s. En los silencios del plano suena entera (en la vista previa de la app aún baja todo el plano). Si la persona le quita el sonido en el storyboard queda a 0 y `natural_audio_was` guarda el de antes: respétalo |
| `accent` | `"none"`: este corte no lleva golpe de zoom aunque le toque. `"flash"`: un destello blanco en el corte a este plano (55 % en el primer fotograma, se va en 5), siempre, también fuera de la parte intensa; el plano entra con corte |
| `zoom` | `"in"` (se acerca, 1,0→1,08), `"out"` (se aleja, 1,08→1,0) o `"none"` (quieto). Sin él, el de siempre (los pares alternan por su posición). Va con el plano: se queda al moverlo. Dos fotos seguidas, una `"out"` y la siguiente `"in"`, se encuentran en el medio (la primera acaba en 1,0 y la segunda empieza en 1,0) |
| `music_out` | `{"fade": s}`: la canción (o el tema que suene) se acaba en este plano: música e imagen se funden a la vez, a silencio y a negro, en sus últimos `s` segundos, con la misma curva (cuarto de seno). Desde el plano siguiente, silencio hasta el próximo `replace` |
| `black` | `true`: un plano negro, sin material (sin `uuid`), en el silencio después de un `music_out`. Dura `seconds` (obligatorio). Solo ahí: `tm edit` y los cambios de planos (también desde la app) se niegan a dejarlo, o una tarjeta, sobre la música |
| `card` | `{"text": "…"}`: una tarjeta, texto blanco centrado sobre negro, serif pequeña (Georgia al 5 % del lado corto: 54 px a 1080p, también en vertical). Sin material (sin `uuid`), en el silencio después de un `music_out`. Dura `seconds` (obligatorio); el texto aparece en `fade_in` s y se va en `fade_out` s (0,5 sin decir), en línea recta. Una frase corta: se lee de un vistazo en la tele |
| `seconds` | lo que dura un plano en el silencio (tarjeta, negro o una foto): segundos, no compases |
| `fade_in`, `fade_out` | una tarjeta: segundos que tarda su texto en aparecer y en irse |
| `key` | lo pone tm en una tarjeta o un negro («card-…», «black-…»): cómo los nombra la app al moverlos o quitarlos. Déjalo como esté; en uno nuevo, no lo pongas |
| `speed` | solo vídeos: velocidad constante. Un vídeo de cámara lenta (100 fps o más: los «Cámara lenta» del iPhone, a 120 o 240) que entra nuevo sin `speed`, `ramp` ni su sonido va frenado solo, a 30 / sus fps (120 → `0.25`, 240 → `0.125`: cada fotograma suyo, uno del montaje), y tm lo dice al guardar; para verlo a velocidad normal, `1`. La persona lo cambia en el storyboard con el interruptor del plano (`tm shot <slug> N --slow on\|off`), y eso se respeta. `2`–`8` para cámara rápida. `window` sigue en segundos del clip: 2 s de clip a `0.25` llenan 8 s |
| `ramp` | solo vídeos: `{"until": s, "speed": x, "to": y, "ease": d}`, a ×x desde el inicio real del plano (`src_in`) y frenando con curva hasta llegar a ×y justo en el segundo `s` del clip; `to` es 1 (velocidad normal) si no se pone, o menos para acabar en cámara lenta (solo en un vídeo de cámara lenta, que tiene fotogramas de sobra: en uno de 30 fps, `to` < 1 repite fotogramas). `ease`: segundos en pantalla que dura el frenado, 2,5 si no se pone (de 0,5 a 6): 2–3 s se leen como «frena al llegar»; 1 s o menos, como un corte de velocidad. La velocidad baja en proporción (a mitad de frenada, √(x·y): ×2,8 de ×8 a ×1), suave al empezar y al acabar. Si hay menos clip rápido del que pide el frenado, frena desde el primer fotograma. La vista previa en vivo frena igual (sigue la misma curva, sin la estela de movimiento del borrador). Un trayecto rápido que frena al llegar. Con `speed` o `ramp` el clip pierde su sonido |
| `frame` | solo vídeos: `[x, y]` de 0 a 1, qué parte se ve al recortar a la forma del montaje (16:9, o 9:16 en uno vertical; por defecto `[0.5, 0.5]`, el centro). En un vídeo vertical de un montaje horizontal, `y` mayor baja el recorte: `[0.5, 0.7]` enseña la plaza en vez del cielo; en uno horizontal de un montaje vertical, `x` elige la franja: `[0.2, 0.5]`, la de la izquierda |
| `act` | si este plano abre una parte de la historia, su título |
| `shot` | tipo de plano: general, medio, primer plano, detalle, retrato, selfie, aéreo, cenital… |
| `why` | para qué está: qué aporta de nuevo a la historia |

## Límites por estilo

| Estilo | Fotos | Vídeos | Plano cómodo / legible | Golpes |
|---|---|---|---|---|
| `epic-trailer` | 0,75–3,5 s | 1–5 s (≥1 compás) | 4,5 s / 3 s | 3, separados 4 compases |
| `ritmo` | 0,4–2 s | 0,4–3 s (≥1 compás) | 2 s / 1,5 s | 6 |
| `calido` | 1,5–5 s | 1,5–7 s (≥1 compás) | 3,5 s / 3 s | ninguno |

Con `bars` se puede pasar del máximo (un vuelo largo de apertura). «Plano cómodo» es lo que usa `tm timeline` para
recomendar cuántos planos caben bien; por debajo del «legible» avisa.

## Duraciones fijas (Corto, Normal, Largo)

Con `"lengths": "steps"` cada plano lleva `bars` 1, 2 o 3: Corto, Normal o Largo, que son 1, 2 o 3 compases de la
canción (2, 4 o 6 si el compás dura menos de 2 s). El motor corta cada plano en un golpe real de la canción, en el
1 del compás. Donde el análisis no oye golpes (una intro sin batería, un parón) sigue el pulso de la canción, y un
golpe suelto o marcado dos veces no descuadra la cuenta.
- La duración del vídeo es la suma de los planos: alargar uno alarga el vídeo. La duración objetivo (`--seconds`) es
  una guía, no un límite; `tm board <slug>` dice cuánto te pasas o te falta.
- Un plano no puede durar más de lo que llena su vídeo (`tm board` da `max_bars` por plano): si el tramo no da, elige
  menos o amplía `window`.
- `bars: 0.5` es Muy corto, medio Corto: solo con canciones rápidas (Corto de 2 compases) y lo elige la persona en
  el storyboard; respétalo.
- Muy muy corto (XXS) es medio compás: `bars: 0.25` si Corto son 2 compases, `bars: 0.5` si es uno (`tm board` da
  `xxs.bars`, sus segundos y, si no se ofrece, por qué en `xxs.block`). Solo si medio compás dura al menos 0,8 s y el
  compás tiene mitad. Solo en ráfagas de la parte intensa, nunca varios seguidos con música tranquila, ni el primer
  plano ni el último (ver editing-rules, Ritmo). Al cambiar de canción (`tm music choose`) cada XXS pasa al `bars` de
  la nueva y cada Muy corto sigue siendo Muy corto. Si la nueva no lo tiene, pasa a lo más parecido (un XXS a Muy
  corto, o a Corto si el compás es de uno; un Muy corto a Corto, que en una lenta es su mismo compás) y la orden lo
  dice; tm lo apunta en `named` y lo devuelve si vuelve una canción que lo tiene. `named` lo escribe tm: no lo toques.
- Sobre un audio que sustituye a la canción (`replace`, ver «Otros audios») los pasos son del tema: Corto es un
  compás suyo, o dos si es rápido (`tm board` da en cada plano su `unit`, lo que dura un compás, `bar_s`, y el tema,
  `theme`). Ahí un plano dura al menos un compás del tema: pedirle menos (`--bars`) se rechaza, y `xxs_block` dice
  por qué; un plano más corto que llega ahí (al moverlo, con `tm edit` o al poner el tema) suena un compás del tema, y
  `tm board` lo da así. Al cambiar de canción, los planos sobre un `replace` no cambian: cuentan los compases del tema.
- Con una intro sin pulso, el plano 1 puede durar «Hasta que entra el ritmo» (`tm board` da `intro.bars`; el plano lo
  marca `intro: true`): `tm shot <slug> 1 --intro`. tm lo apunta en `named: "intro"`; cambiar el largo o la canción lo
  quita.
- El último plano puede durar «Hasta el final de la canción» *(Albert, México: la cola de la canción no sonaba)*:
  `tm shot <slug> <n> --to-end`. Va desde su corte hasta donde la canción deja de sonar (su final natural, ver «Otros
  audios»; sin cola, su último golpe), encaje o no en compases: sus pasos no cuentan. La música acaba sola, sin
  fundido; la imagen funde a negro igual. `tm board` da lo que duraría (`end.seconds`) y, si es un vídeo sin material
  para tanto, por qué no (`end.block`); el plano lo marca `end: true`. tm lo apunta en `named: "end"`; cambiar el
  largo lo quita, y solo cuenta en el último plano. Si empieza en el último golpe o después, no hay. Úsalo cuando el
  montaje acaba con la canción y su cola merece oírse (un acorde que se apaga); con otros audios, vale igual sobre la
  canción o sobre un `replace` (este, como mucho hasta el final de su tramo).
  `tm board` da `unit`: los compases de un Corto con esta canción.
- Otros valores (1.5, 4, 3.5…) son «Otra duración» de la persona: un número entero de compases (`bars` × los compases de
  Corto; `tm board` da `bars_exact`). Tú usa 1, 2 o 3; los suyos, respétalos.
- Un montaje de antes, sin `lengths`, se pasa a pasos con `tm board <slug> normalize` (redondea al más cercano y avisa).
- Con pasos, las reglas del reparto libre de abajo no se aplican: manda `bars`.
- Lo que se añade con `tm shot <slug> --add <uuid>` entra en Corto, con su tramo del guion. Sin `--to` ni `--part`,
  va justo detrás del plano de en medio (del 2 al penúltimo) con la hora de captura (`created`) más tardía que no
  pasa de la suya, y en su parte (un par cuenta por su primera foto). El gancho y el cierre no cuentan para la hora
  (suelen ir fuera de orden), y nunca entra delante del plano 1 ni detrás del último. La orden
  dice en qué plano ha entrado.
- Hacer sitio: si lo que se añade (`--add`), se alarga (`--bars`, `--bars-exact`, `--intro`) o se desagrupa
  (`--ungroup`) no cabe en la canción, tm acorta otros planos solo, un paso cada vez, hasta que cabe; si ni así, no
  se hace (código 2). Cuál baja, por este orden: lo que va detrás de lo que cambia o de donde entra lo nuevo (la
  persona ajusta de delante hacia atrás: lo de delante solo baja si detrás ya no hay de dónde sacar); lo que la persona no ha tocado (`touched` vacío: como lo propusiste, o
  ya acortado por tm), y de lo que ha tocado, lo que tocó hace más tiempo; dentro de eso, el más largo; entre
  iguales, el más lejos de lo que cambia y de lo ya acortado. Nunca una ★, lo que cambia, una tarjeta, un negro, un
  plano en el silencio, uno sobre un «replace», uno con nombre ni por debajo de Corto. La frase dice cuáles bajan.
  `tm shot <slug> --undo-room` lo deshace entero (lo añadido fuera, el par otra vez junto, los largos como eran)
  mientras el storyboard no cambie. `touched` lo escribe tm cada vez que la persona cambia una duración en la app: no lo
  toques; tu propuesta lo deja vacío.
- `tm shot <slug> N --group left|right` junta dos planos sueltos seguidos de la misma parte, fotos o vídeos, en un
  plano partido (`pair_with`), con la duración y el sitio de la izquierda y sus `why` unidos con « · ». Un vídeo de la
  derecha se lleva su tramo, su velocidad y su encuadre (`pair_window`, `pair_speed`, `pair_frame`); el par entra
  mudo y sin rampa (las de antes se guardan). `--ungroup` lo separa en dos planos: el primero con la duración del par y
  los dos como eran al agruparlos (`pair_was`, lo escribe tm: no lo toques; en un par del guion, los dos con la
  duración del par); cada vídeo, con el tramo, la velocidad y el encuadre que tenía en el par, y con su sonido: el del
  par si sonaba él, o el de antes de agrupar. Los dos dicen cuánto cambia el montaje y mueven los audios con su parte.
- En un par con vídeo, `tm shot <slug> N --sound on|off` y `--slow on|off` van con `--side left|right` (sin él, el
  único vídeo del par). Suena como mucho un lado: con uno sonando, el otro se niega hasta quitarle el sonido a ese.

## Otros audios

Además de la canción elegida, el montaje puede llevar otros audios: un tema que la sustituye desde un plano (un final
con otra música, un estallido de cierre) o un sonido encima de un momento (un efecto, una sintonía corta). Solo en
montajes por pasos (`lengths: "steps"`). Cada uno sale de una canción del proyecto (`tm music search`,
`tm music add`; un efecto es otra entrada más) y se coloca con `tm audio`, que lo guarda en el proyecto (no en `montaje.json`; `tm audio ls` los lista):

| Campo | Qué es |
|---|---|
| `id` | la canción del proyecto (`tm music list <slug>`), descargada y analizada; no la elegida |
| `window` | `[inicio, fin]` en segundos de esa canción. Sin `--window`: un efecto de menos de 20 s, entero; si no, unos 8 compases que acaban en el final de la canción |
| `at` | dónde empieza: `{"shot": n}`, al empezar el plano n (desde 1); en «over» también `{"shot": n, "bar": k}`, k compases después. Siempre cae en un compás de lo que suene ahí, contado desde el plano: tras una racha impar de XXS, medio compás desplazado, como los cortes |
| `mode` | `replace`: la canción deja paso desde ese plano hasta el final del montaje (o hasta el siguiente `replace`) y no vuelve; los planos de encima cuentan los compases del tema nuevo. `over`: suena encima; los cortes siguen la canción, que baja 12 dB debajo durante todo el efecto, como con el sonido real. Todos (la canción, un `replace` y un `over`) bajan bajo el sonido real de los clips solo mientras suena (ver `natural_audio`) |
| `transition` | `crossfade` (por defecto en `replace`): fundido de igual potencia de medio compás, centrado en el compás. `cut` (por defecto en `over`, para que el ataque del efecto no llegue tarde): corte en el compás (con 10 ms para que no chasquee); en un `replace`, solo si el tema entra con un golpe (una fanfarria, un acorde, el arranque de una sintonía de película). Se aplica al entrar y al salir |
| `fade_bars` | solo `replace` con `crossfade`: cuántos compases de la canción que sale dura el fundido de entrada (0,25–16; sin él, medio compás). Centrado en el compás si el tema tiene material antes de su entrada; si no, empieza antes lo que tenga y la que sale sigue debajo el resto, sin acortarse. `--fade N` en `tm audio add` o `set` |
| `gain` | dB sobre su nivel (0 por defecto) |

- `tm audio add <slug> <id> --at <plano>[:<compás>] [--window a,b] [--mode replace|over] [--transition cut|crossfade] [--fade compases]`
  imprime el número del audio; `tm audio set <slug> <n> …` cambia lo que se le pase; `tm audio rm <slug> <n>`;
  `tm audio ls <slug> [--json]` los lista con dónde suenan (`span`) y, si no suenan, por qué (`problem`).
- Se niega, en claro: una canción que no está en el proyecto, dos `replace` que se pisan, un plano que no existe,
  un `replace` en el plano 1 (eso es elegir otra canción: `tm music choose`) y un `replace` cuyo tramo empieza en la
  cola sin golpes de su canción.
- Los planos sobre un `replace` deberían llegar justo al final de su tramo: `tm storyboard` avisa si se corta antes
  de su final o si los planos siguen más allá. Después del último golpe, muchas canciones tienen una cola (el último
  acorde que se apaga): su **final natural** es donde la cola se queda 40 dB por debajo de lo fuerte de la canción
  (percentil 95 del nivel) durante 0,5 s (el umbral clásico de «Truncate Silence» de Audacity; `silencedetect` de
  ffmpeg mide igual con −60 dB). El análisis lo guarda (`end`, versión 2; un análisis de antes se completa solo). Solo
  cuenta cuando el tramo del `replace` pasa de su último golpe (`--window` hasta el final natural, como el tema de los
  Vengadores, o el tramo por defecto, que llega al final del archivo): entonces el último plano sobre él puede pasar
  del último golpe hasta el final natural, y la música acaba ahí, sin fundido; si el tramo acaba antes del final
  natural, hasta el final del tramo, y ahí funde (nunca suena más allá de su tramo); los planos de antes no pueden pasarlo, y si el último lo pasa en más de lo que queda,
  `tm timeline` se niega («se acaba … sobran N tiempos»). La cola no tiene golpes: no hay cortes ni compases en ella.
  La canción del montaje no se alarga a su cola por su tramo: solo con «Hasta el final de la canción» en el último
  plano (`--to-end`, ver «Duraciones fijas»). «La canción entera dura…» (y «Ajustar a la canción») cuenta hasta su final
  natural. Ajústalo con las duraciones o con `--window` (empezando antes). Si acaba antes del final de su canción,
  funde al acabar; si acaba en su final, suena entero.
- El audio se queda en su sitio de la historia, no pegado al plano que lo empieza, al mover, quitar o añadir planos
  (con `tm shot`, desde la app o con `tm edit`):
  - Si empieza en la cabeza de una parte, es de esa parte: empieza en el plano que la abra después del cambio, aunque
    entre una parte nueva antes, otro plano pase a abrirla o el suyo salga de ella. Si la parte desaparece, sigue la
    regla de abajo.
  - Si empieza a media parte, empieza en el plano que queda justo después de los que estaban antes de él. Si se quita
    su plano, pasa al que ocupa su sitio; si se mueve su plano a otro sitio, el audio no se va con él.
  - `tm edit` dice qué audio cambia de número, y se niega si ya no están ni su parte, ni su plano ni el de antes:
    quítalo, guarda y vuelve a ponerlo. Un cambio de planos que dejaría un `replace` en el plano 1 se rechaza,
    como en `tm audio`.

Dos ejemplos:
- **Un final con otro tema** (el cierre de Disney): `tm audio add <slug> <id> --at 31`, con 31 el primer plano de la
  última parte. La canción funde al tema en el compás y suenan los últimos 8 compases del tema; los planos 31…
  cuentan sus compases y el último llega con su última nota. Con `--transition cut` si el tema arranca con un golpe
  (la fanfarria de los Vengadores): entonces la canción se corta en seco en el compás.
- **Un efecto encima**: `tm audio add <slug> claxon --at 12:1 --mode over`. El claxon suena entero un compás después
  de empezar el plano 12, la canción baja debajo y los cortes no cambian.

## Cómo reparte el motor el tiempo (montajes sin `lengths`)

- La música es una rejilla de tiempos (beats). Cada plano dura un número entero de tiempos; en la parte tranquila los
  cortes caen en compás.
- Con un `hero`, el montaje se parte en dos: los planos **anteriores** llenan exactamente la parte tranquila y los
  **posteriores**, la intensa. Si delante del `hero` hay más planos de los que caben, el `hero` no cae en el golpe.
- El motor reparte el tiempo libre a partes iguales entre los planos sin `bars`, respetando los mínimos del estilo
  (fotos `photo_min_s`, vídeos `video_min_s` y al menos un compás si el clip da para ello) y los máximos
  (`video_max_s`, salvo con `bars`).
- `tm timeline` imprime antes el presupuesto de cada parte: tiempos disponibles, planos, tiempos fijos y cuánto toca a
  cada plano libre. Si no cuadra, lo dice: quita planos, mueve el `hero` o ajusta `bars`, y vuelve a ejecutarlo.

## Final con silencio y tarjeta («post-créditos»)

La canción se acaba, todo a negro y en silencio, una tarjeta, y entra el tema con un golpe sobre las dos últimas fotos
(la escena post-créditos de las películas de Marvel). Así, con los planos 53–55 de Disney:

```json
{"uuid": "C824D504", "bars": 2, "music_out": {"fade": 1.5}},
{"black": true, "seconds": 1.0},
{"card": {"text": "Los Vengadores volverán pronto…"}, "seconds": 3.0, "fade_in": 0.5, "fade_out": 0.5},
{"black": true, "seconds": 0.5},
{"uuid": "318C91DE", "bars": 1, "zoom": "out", "accent": "flash"},
{"uuid": "531AA41C", "bars": 7, "zoom": "in"}
```

y el tema en el primer plano después del silencio, con corte: `tm audio set <slug> 1 --at 57 --window 100.8,120.5`
(`tm audio add … --transition cut` si aún no está). Lo que hace el motor:

- Plano 53: la canción y la imagen se funden a la vez en su último segundo y medio.
- Del 54 al 56 nada suena (ceros digitales, sin la canción debajo ni bajadas por sonido real) y duran sus `seconds`.
  Solo sonaría ahí el sonido real de un vídeo puesto en el silencio (`natural_audio`) o un `over` anclado en él;
  la tira de la app los marca «Silencio» y el total los cuenta.
- El `replace` entra con corte (aunque diga `crossfade`) en el compás del tema donde empieza su tramo: su primera
  muestra cae en el primer fotograma del plano 57.
- Ninguna transición suave ni golpe de zoom dentro del silencio ni al salir de él; el 57 lleva el destello.
- El último plano llega al final natural del tema (ver «Otros audios»).
- Al mover o quitar planos, `music_out` se queda en la frontera de la historia donde estaba (como un audio).

## Fotos verticales, pares y recorte

El vídeo es 16:9. Un vídeo vertical solo se recorta para llenar el cuadro y puede cortar cabezas; una foto vertical
sola va entera, con los lados desenfocados. Empareja dos verticales con `pair_with`, o comprueba el recorte en el
storyboard. `tm storyboard` avisa de cada vertical sola.

Un montaje vertical (`tm new … --format vertical`, para historias de Instagram: 9:16, 1080×1920, sin 4K) es lo mismo
al revés. Lo que no casa con su forma es lo horizontal: un vídeo horizontal solo se recorta a 9:16 (elige la franja
con `frame`: `[x, 0.5]`); una foto horizontal sola va entera, con arriba y abajo desenfocados; dos horizontales con
`pair_with` van una encima de la otra (la del plano arriba; `pair_with`, abajo) y llenan la pantalla. El material
vertical llena el cuadro. `tm storyboard` avisa de cada horizontal sola. El formato se elige al empezar (en la app, con «Empezar»;
`tm set --format` solo antes de que haya montaje) y no cambia. Los rótulos y las tarjetas miden lo mismo que en horizontal, y el rótulo sube por encima del 20 % de abajo,
que en una historia tapa la interfaz de Instagram. Una historia admite como mucho 60 s por vídeo: un resumen de
3 minutos no cabe en una.

## Sonido real y golpes

- `natural_audio` es la forma de que se oiga una risa, un grito del juego o una frase. Elige el tramo desde la
  transcripción (`transcript`) y el guion del vídeo, con medio segundo de margen antes de la primera palabra y
  después de la última si el clip lo tiene: el sonido entra y sale con un fundido de 0,5 s y se comería sus bordes.
  Con la app conectada y un montaje que pasó por Qué escuchar (`ok: true` en `tm listen <slug> --json`, `listen_ok`
  en `tm status <slug> --json`), ponlo solo en los vídeos con `use_sound: true` ahí (la decisión de la persona), con
  `window` cubriendo los tiempos de `said`; nunca en los de `use_sound: false`. Un montaje de antes de ese paso
  conserva el `natural_audio` que ya tiene.
- Los golpes de zoom (`accent`) los pone el motor: el corte del estallido y los mayores saltos de energía de la parte
  intensa, separados según el estilo. Quita el que estorbe con `"accent": "none"`.
- Las transiciones (fundidos, barridos) las elige el estilo; no se configuran por plano.
