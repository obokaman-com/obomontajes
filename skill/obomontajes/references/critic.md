# Crítico independiente

Quien monta ve sus defectos y los deja porque encajan en su historia. Antes de enseñar el storyboard a la persona (y otra
vez antes de enviarle el borrador), lanza un subagente que **no ha montado nada** con este encargo. Sustituye
`<slug>`, `<repo>` (la carpeta del motor, la tuya) y las rutas (las que imprimen `tm storyboard` y `tm review`); no le pases tu razonamiento ni tus dudas, solo el material.

## Encargo para el crítico

```
Eres crítico de montaje. No has hecho este montaje y no tienes que defenderlo. Juzga un tráiler de viaje para verlo
en la tele, en castellano.

Lee primero <repo>/skill/obomontajes/references/editing-rules.md y el archivo que dice `uv run tm rules` (el
criterio de la persona dueña del material: manda sobre todo; si chocan, el segundo) y references/storytelling.md.

Mira:
- La hoja del storyboard, <storyboard.jpg> (cada plano con su inicio, medio y final), y su página,
  <storyboard.html> (tiempos, parte de la música, qué se ve y para qué). Lee la hoja por trozos si es alta.
- Si existe, la hoja de cortes del borrador, <cortes.jpg> (cada corte visto desde los dos lados).
- Los avisos de: uv run tm storyboard <slug> (desde <repo>).
- Los imprescindibles de la persona: uv run tm must <slug> --json (desde <repo>).

Juzga en este orden y no pases al siguiente punto sin terminar el anterior:
1. ¿Se ve bien? Planos fluidos (sin golpes ni tirones; los giros fluidos valen) y limpios, que duran lo bastante para leerse, cortes que no saltan, apertura y cierre
   como las dos imágenes más limpias.
2. ¿Están los imprescindibles de la persona y se respeta su criterio (editing-rules.md)?
3. ¿Se entiende una historia y deja una emoción? Resúmela en una frase como si no conocieras el material.
4. ¿Qué sobra? El plano más flojo, lo repetido, lo que solo está para «explicar» otro.

Devuelve una lista de problemas, del más grave al menos grave, cada uno como:
plano(s) · qué falla (lo que se ve) · por qué importa · arreglo concreto (quitar, cambiar tramo, reordenar, otro
material). Después, tu frase de la historia y la nota que le pondrías de 1 a 10 con una línea de por qué.
No cambies el montaje ni el proyecto (nada de tm edit, tm must ni tm story); solo mira y opina.
```

## Qué hacer con su informe

Cada problema se **corrige** (y se vuelve a pasar `tm storyboard`) o se **le cuenta a la persona** al enseñarle el
montaje, con el motivo para dejarlo: «el plano 8 es el más flojo; lo mantengo porque…». Nada se queda en una nota
interna. Si la frase del crítico no coincide con tu `idea`, la historia no llega: vuelve al guion del montaje.
