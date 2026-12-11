# Cómo está hecho

OboMontajes tiene cuatro piezas. Claude dirige el montaje siguiendo la skill, y todo lo que se calcula o se renderiza
lo hace el motor `tm`. La app es la pantalla desde la que la persona lo sigue y decide.

```
  App (navegador)  ⇄  servidor local (Node)  ⇄  una sesión de Claude Code por montaje
       app/web           app/server                    │  skill/obomontajes
                              │                        │  herramientas mcp__montajes__* (app/bridge)
                              └──────── uv run tm … ───┘
                                          tm/ (Python)  →  render nativo (tm/native, Swift)
                                                         →  Remotion (render/): vista previa y plan B
```

## Las piezas

- **`tm/`, el motor** (Python, `uv run tm …`). Lee la fototeca de Fotos en solo lectura (`osxphotos` y su base de
  datos) y baja de iCloud los originales que hacen falta. Hace las hojas de contacto, analiza fotos (Vision), vídeos
  y canciones (beat-this y All-In-One para pulsos y partes, mlx-whisper para lo que se dice) y busca y baja la música
  (yt-dlp). Después reparte el tiempo al ritmo, hace el storyboard y renderiza. El estado de cada montaje vive en su
  `project.json`. `uv run tm --help` lista los comandos.
- **`tm/native/`, el render**. Un programa en Swift con AVFoundation y Core Image compone el vídeo plano a plano. Es
  unas seis veces más rápido que Remotion y se mide igual que él. Se compila la primera vez que hace falta.
- **`render/`, Remotion** (React). La misma composición sirve para la vista previa en vivo de la app y para
  rehacer un render si el nativo falla.
- **`app/`, la app**. `server/` es un servidor HTTP en `127.0.0.1:4870` protegido con un token. Abre una sesión de
  Claude Code por montaje (`sessions.ts`), con la skill y permisos solo para `uv run tm` y su carpeta de trabajo.
  `bridge/` es el servidor MCP que le da a esa sesión las herramientas para hablar con la app (`ask`, `ready`,
  `status`…). `web/` es la interfaz (React y Vite). Se abre en el navegador y se puede instalar como app.
- **`skill/obomontajes/`, la skill**. Es el oficio: el flujo de nueve pasos, cómo se cuenta una historia con el
  material, el formato del montaje y las reglas aprendidas de montajes reales. `setup.sh` la enlaza en
  `~/.claude/skills/obomontajes`.

## Dónde se guarda cada cosa

| Qué | Dónde |
|---|---|
| Montajes, material descargado y canciones | `~/Movies/Montajes` (`TM_HOME` lo cambia) |
| El nombre de quien la usa y sus reglas aprendidas | `~/.config/obomontajes/` (`ajustes.json`, `reglas.md`) |
| El lanzador | `~/Applications/OboMontajes.app` (`tools/make-launcher.sh`) |
| Modelos de audio (pulsos, transcripción) | `~/.cache/huggingface` y `~/.cache/demucs-mlx`, la primera vez que se usan |

La fototeca nunca se modifica. La única escritura en Fotos es el botón «Guardar en Fotos» de la pantalla Final: añade
el montaje terminado al álbum «Montajes».

## Trabajar en el motor

- Pruebas: `uv run pytest -q` es la pasada rápida, sin renders de verdad. `uv run pytest -q -m ""` es la completa.
  Para la app y Remotion, `cd app && npm test` y `cd render && npm test`.
- Una técnica nueva de montaje (una rampa, un fundido, una mezcla) se prueba sobre material sintético en el que la
  magnitud se lee fotograma a fotograma, y se compara con la curva teórica.
- `uv run tm doctor` comprueba el Mac; `./setup.sh` instala lo que falte y se puede repetir.

Otros documentos: [pruebas previas](pruebas-previas.md) (las medidas con las que se eligieron las herramientas) y
la [rúbrica del storyboard](rubrica-storyboard.md) (cómo se compararon a ciegas montajes de distintos directores).
