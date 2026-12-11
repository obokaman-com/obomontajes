# OboMontajes

Montajes de vídeo de tus viajes, hechos con Claude a partir de tus fotos y vídeos de Fotos: un tráiler de un minuto o
un resumen de tres, con música y cortes al ritmo, para verlos en la tele.

![La pantalla de inicio, con los montajes de cada viaje](docs/img/inicio.jpg)

Le dices a Claude qué viaje o qué días quieres y qué momentos no pueden faltar. Claude mira todo el material, foto a
foto y vídeo a vídeo, encuentra la historia y te va enseñando cada paso para que decidas:

1. **Material.** Te propone una selección de lo mejor de cada momento, sin casi iguales. Tú quitas, añades y marcas
   lo que va «sí o sí».
2. **Música.** Te propone tres canciones, cada una con el tramo que usaría y por qué.
3. **Guion.** La idea del montaje, sus partes y cómo se encadenan con la música.
4. **Storyboard.** El montaje plano a plano, con vista previa en vivo. Puedes cambiar el orden y la duración de cada
   plano.
5. **Estilo, borrador y final.** Eliges el estilo, comentas el borrador en el instante exacto que quieras cambiar, y
   el final se guarda en Fotos con un botón.

![El storyboard: la vista previa en vivo y cada plano con su parte, su duración y para qué está](docs/img/storyboard.jpg)

Lo que comentas se convierte en reglas que Claude sigue en los montajes siguientes.

![El borrador, con sus versiones y los comentarios en el tiempo](docs/img/borrador.jpg)

## Qué hace falta

- Un Mac con chip Apple (M1 o posterior). Se ha probado en macOS 27.
- La fototeca en la app Fotos. Si usas Fotos de iCloud con «Optimizar almacenamiento», los originales se bajan solos
  cuando hacen falta.
- Una cuenta de Claude que incluya Claude Code (Pro, Max o de equipo).
- Unos 5 GB libres para instalarla. El repo ocupa unos MB; lo demás son las dependencias que baja `setup.sh` y los
  modelos de audio, que se bajan la primera vez que se usan.
- Sitio para los montajes: los vídeos de cada viaje se bajan enteros, de medio GB a más de 10 en un viaje largo.

## Instalarla

```sh
git clone https://github.com/obokaman-com/obomontajes.git
cd obomontajes
./setup.sh
```

`setup.sh` instala lo que falte con [Homebrew](https://brew.sh) (ffmpeg, Node, uv y Claude Code) y las dependencias.
Te pide tu nombre, para que Claude te hable por él, y que inicies sesión en Claude. Después crea el lanzador
**OboMontajes** en `~/Applications` y pide permiso para leer Fotos. Se puede volver a ejecutar cuando quieras: solo
hace lo que falta.

Al terminar, comprueba el Mac línea a línea (`uv run tm doctor`). Si algo sale en rojo, la misma línea dice cómo
arreglarlo. Lo más habitual es dar **Acceso total al disco** a la Terminal y a OboMontajes en *Ajustes del Sistema
→ Privacidad y seguridad*, para que puedan leer la fototeca.

## Usarla

Abre **OboMontajes** desde `~/Applications` (o arrástrala al Dock). Se abre en el navegador, y desde ahí se puede
instalar como app. Pulsa **Nuevo montaje** y escribe lo que quieres: «un tráiler del viaje a Roma de abril», «los
cumpleaños de Laia de cada año».

El primer montaje tarda más: bajar los vídeos de iCloud, describirlos y preparar los planos lleva su tiempo. Un
borrador se renderiza en unos minutos.

Sin la app, también se puede pedir a Claude Code desde el terminal («hazme un tráiler de Sant Pau»): la skill sigue
el mismo flujo y te enseña cada paso en la conversación.

## Privacidad

- La fototeca se lee y nunca se modifica. Lo único que se escribe en Fotos es el montaje terminado, en el álbum
  «Montajes», cuando pulsas «Guardar en Fotos».
- Las fotos y los vídeos no se suben a ningún servicio. Para describir el material, Claude mira hojas de contacto y
  fotogramas reducidos: esas imágenes van a Anthropic como parte de la conversación, igual que cualquier imagen que
  le enseñes a Claude.
- La música se busca y se baja de YouTube para uso privado. Los montajes son para verlos en casa: si publicas uno,
  la canción tiene sus derechos.

## Licencia

[MIT](LICENSE). Clawd, el personaje que acompaña cada montaje en la app, es de Anthropic y no entra en esta licencia.
El render de vista previa usa [Remotion](https://www.remotion.dev/license), gratis para particulares y empresas de
hasta tres personas.

Las fotos, los vídeos y la música de las capturas son de Wikimedia Commons, con licencias libres:
[créditos](docs/img/creditos.md).

Cómo está hecho por dentro y cómo trabajar en ella: [docs/como-esta-hecho.md](docs/como-esta-hecho.md).
