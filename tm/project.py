"""project.json: la fuente de verdad compartida entre el director (agente) y la página de revisión."""
import fcntl
import json
import os
import secrets
import tempfile
import threading
from contextlib import contextmanager
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Callable, Iterator, Literal, TypeVar

from pydantic import BaseModel, ConfigDict, Field, model_validator

from tm import config


T = TypeVar("T")


class _Model(BaseModel):
    # La página futura puede añadir campos: no se pierden al leer y guardar.
    model_config = ConfigDict(extra="allow")


def parse_days(text: str) -> list[tuple[date, date]]:
    """«2016-04-02,2016-04-03,2018-04-28..2018-04-29» → tramos ordenados, con los días seguidos juntos. Un día suelto
    es un tramo de un día; `desde..hasta`, uno de varios. ValueError si no se entiende o va al revés."""
    from datetime import timedelta

    spans = []
    for part in (x.strip() for x in text.split(",")):
        a, _, b = part.partition("..")
        lo, hi = date.fromisoformat(a), date.fromisoformat(b or a)
        if lo > hi:
            raise ValueError(part)
        spans.append((lo, hi))
    if not spans:
        raise ValueError(text)
    out: list[tuple[date, date]] = []
    for lo, hi in sorted(spans):
        if out and lo <= out[-1][1] + timedelta(days=1):
            out[-1] = (out[-1][0], max(out[-1][1], hi))
        else:
            out.append((lo, hi))
    return out


class Source(_Model):
    """De dónde sale el material: un tramo `date_from`–`date_to`, o varios (`ranges`: días sueltos como los cumpleaños
    de cada año, sin lo de entre medias). Con `ranges`, `date_from` y `date_to` son el primer y el último día."""

    kind: Literal["photos"]
    date_from: date
    date_to: date
    ranges: list[tuple[date, date]] = Field(default_factory=list)
    bbox: tuple[float, float, float, float] | None = None  # lat_min, lon_min, lat_max, lon_max
    album: str | None = None

    @model_validator(mode="before")
    @classmethod
    def _span_of_ranges(cls, v):
        if isinstance(v, dict) and v.get("ranges"):
            days = [date.fromisoformat(d) if isinstance(d, str) else d for r in v["ranges"] for d in r]
            v = {**v, "date_from": min(days), "date_to": max(days)}
        return v

    def spans(self) -> list[tuple[date, date]]:
        return list(self.ranges) or [(self.date_from, self.date_to)]


class Window(_Model):
    start: float
    end: float
    score: float
    reasons: list[str] = Field(default_factory=list)


class Asset(_Model):
    uuid: str
    kind: Literal["photo", "video"]
    filename: str
    created: datetime
    favorite: bool = False
    width: int
    height: int
    duration: float | None = None
    fps: float | None = None  # fotogramas por segundo del vídeo original (lo guarda tm analyze-videos)
    scores: dict[str, float] = Field(default_factory=dict)
    previews: list[str] = Field(default_factory=list)
    original: str | None = None
    status: Literal["candidate", "suggested", "chosen", "rejected"] = "candidate"
    reason: str | None = None
    group: str | None = None
    windows: list[Window] = Field(default_factory=list)
    description: str | None = None  # qué se ve en la foto, escrito por el director
    story: list[dict] = Field(default_factory=list)  # guion del director: [{start, end, text, star?, avoid?}]
    transcript: list[dict] = Field(default_factory=list)  # audio transcrito (Whisper local), ya filtrado
    pantry: bool | None = None  # despensa: None sin decidir, True dentro, False fuera (no es el montaje)
    place: str | None = None  # sitio que Fotos le puso (ciudad o lugar); solo se lee, nunca se escribe en Fotos
    sure: bool = False  # «sí o sí»: la persona lo quiere en el montaje; siempre implica estar en la despensa
    heard: bool = False  # ya se transcribió, aunque saliera vacío (un proyecto de antes vale `bool(transcript)`)
    use_sound: bool | None = None  # lo que decide la persona: quedarse con el sonido de este vídeo
    sound_hint: bool | None = None  # lo que sugiere Claude; la decisión de la persona gana

    @model_validator(mode="before")
    @classmethod
    def _heard_of_old_projects(cls, data):
        if isinstance(data, dict) and "heard" not in data:
            data = {**data, "heard": bool(data.get("transcript"))}
        return data

    def look(self) -> dict:
        """Lo que la app enseña al verlo en grande: cuándo, dónde y el vídeo bajado (de una foto nunca el original:
        sería el HEIC)."""
        return {"created": self.created.isoformat(), "place": self.place,
                "original": self.original if self.kind == "video" else None}


class Section(_Model):
    start: float
    end: float
    label: str


class MusicAnalysis(_Model):
    bpm: float
    beats: list[float]
    downbeats: list[float]
    sections: list[Section]
    energy: list[float]
    energy_hz: float
    duration: float
    # su final natural (s): donde la cola que suena tras el último golpe queda 40 dB por debajo de lo fuerte
    # (`music.natural_end`). None en un análisis de antes: se calcula de `energy`
    end: float | None = None


class MusicCandidate(_Model):
    id: str
    title: str
    url: str
    path: str | None = None
    reason: str
    analysis: MusicAnalysis | None = None
    window: tuple[float, float] | None = None
    status: Literal["proposed", "chosen", "rejected"] = "proposed"


class AudioTrack(_Model):
    """Otro audio del montaje, además de la canción (`tm audio`; ver skill/obomontajes/references/edit-spec.md).

    - `id`: una de las canciones del proyecto (`music`), añadida con `tm music add` (un efecto también es una).
    - `window`: el tramo que suena de ella.
    - `at`: dónde empieza, en la estructura del montaje: al empezar el plano `shot` (desde 1) y, solo en «over»,
      `bar` compases después (siempre en un compás de la canción que suena ahí).
    - `mode`: «replace», la canción del montaje deja paso a esta desde `at` hasta el final (o hasta el siguiente
      «replace»), y los planos de encima cuentan compases en su rejilla; «over», una capa encima: la canción sigue,
      manda en los cortes y se agacha debajo, como bajo el sonido de un clip.
    - `transition`: «cut» o «crossfade», al empezar y al acabar (si no acaba en el final de su canción, se funde).
    - `fade_bars`: solo «replace» con «crossfade»: cuántos compases de la que sale dura el fundido de entrada (sin él,
      medio compás). Centrado en el compás si el tema tiene material antes; si no, empieza antes lo que tenga y la
      que sale sigue debajo el resto, sin acortarse.
    - `gain`: dB sobre su volumen (0 tal cual)."""
    id: str
    window: tuple[float, float]
    at: dict
    mode: Literal["replace", "over"] = "replace"
    transition: Literal["cut", "crossfade"] = "crossfade"  # Albert: el fundido, salvo que el tema entre con un golpe
    gain: float = 0.0
    fade_bars: float | None = None


class Card(_Model):
    """Una tarjeta de texto sobre negro: serif pequeña, blanca, centrada (un plano sin material: `EditItem.card`)."""
    text: str


class EditItem(_Model):
    uuid: str = ""  # vacío en una tarjeta o un negro: no son material de la despensa
    window: tuple[float, float] | None = None
    emphasis: Literal["normal", "hero"] = "normal"
    pair_with: str | None = None
    bars: float | None = None  # duración fija en compases (p. ej. un vuelo de dron que debe respirar)
    # lo escribe tm: cuándo eligió la persona su duración en la app (un número que crece con cada cambio: el mayor, lo
    # último que tocó). None: como la propuso Claude, o como la dejó tm al hacer sitio. «Hacer sitio» acorta antes lo
    # que no ha tocado, y de lo que ha tocado, lo que tocó hace más tiempo (`board._make_room`)
    touched: int | None = None
    # lo escribe tm: el largo con nombre que eligió la persona cuando su valor depende de la canción. «xs», «xxs»: la
    # canción de ahora no lo tiene y se le devuelve si vuelve una que sí (`board.keep_xxs`); «intro»: el plano 1 dura
    # «Hasta que entra el ritmo» (`board.set_intro`); «end»: el último plano dura «Hasta el final de la canción», desde
    # su corte hasta el final natural de lo que suena (`board.set_end`, `timeline.to_end`). None en todo lo demás
    named: Literal["xxs", "xs", "intro", "end"] | None = None
    # lo escribe tm al agrupar dos fotos (`board.group`): las dos como eran, para devolverlas así al desagrupar:
    # {"item": el plano de la segunda, "why" y "emphasis": los de la primera, "unit": Corto con la canción de entonces}.
    # Un par del guion no lo tiene (ni uno cuyo recuerdo es de otra foto): al desagruparlo, las dos se quedan lo del par
    pair_was: dict | None = None
    why: str | None = None  # qué aporta este plano a la historia
    act: str | None = None  # si empieza una parte de la historia, su título
    shot: str | None = None  # tipo de plano: general, medio, primer plano, detalle, aéreo, cenital, selfie…
    natural_audio: float = 0.0  # volumen del sonido real del clip (0–1); la música baja por debajo
    # "none": este corte no lleva golpe aunque caiga en el estallido; "flash": un destello blanco en el corte, siempre
    accent: Literal["auto", "none", "flash"] = "auto"
    speed: float = 1.0  # 0,25: cámara lenta (vídeos a 120 fps); 2–8: cámara rápida
    ramp: dict | None = None  # {"until", "speed", "to", "ease"}: a ×speed, frena `ease` s hasta ×to en `until` (tm.speed)
    frame: list[float] | None = None  # [x, y] 0–1: qué parte del vídeo se ve al recortarlo (0,5 = centro)
    # Un par con un vídeo a la derecha (`pair_with`): su tramo, su velocidad y su encuadre, como `window`, `speed` y
    # `frame` para el lado izquierdo. Solo suena un lado: `natural_audio` es el volumen del que suena, la izquierda o,
    # con `pair_sound`, la derecha. Un par no lleva rampa
    pair_window: tuple[float, float] | None = None
    pair_speed: float = 1.0
    pair_frame: list[float] | None = None
    pair_sound: bool = False
    zoom: Literal["in", "out", "none"] | None = None  # fijo; sin él, el de siempre (el par alterna por su posición)
    # Un plano sin material: una tarjeta de texto (`card`) o negro (`black`), en el silencio después de un `music_out`:
    # duran `seconds`
    card: Card | None = None
    black: bool = False
    # cómo se nombra una tarjeta o un negro (no tienen uuid): «card-…» o «black-…», lo pone tm la primera vez y se
    # queda; la app lo manda como `--expect` al moverlo o quitarlo (`board.shot_key`)
    key: str | None = None
    seconds: float | None = None  # lo que dura en silencio (después de un `music_out` y antes del siguiente «replace»)
    fade_in: float | None = None  # una tarjeta: segundos que tarda en aparecer su texto (0,5 sin decir)
    fade_out: float | None = None  # y en irse
    # acaba la canción (o el tema) con este plano: música e imagen se funden a la vez, a silencio y a negro, en sus
    # últimos `fade` s; desde el siguiente, en silencio hasta el próximo «replace»
    music_out: dict | None = None

    @model_validator(mode="after")
    def _something_to_show(self):
        if not self.uuid and self.card is None and not self.black:
            raise ValueError("un plano necesita material (uuid), una tarjeta (card) o negro (black)")
        if not self.media and not (self.seconds or 0) > 0:
            raise ValueError("una tarjeta o un negro dura sus segundos: falta `seconds`")
        if not self.media and not self.key:
            self.key = f"{'card' if self.card is not None else 'black'}-{secrets.token_hex(4)}"
        return self

    @property
    def media(self) -> bool:
        """Un plano de la despensa (foto, vídeo o par), no una tarjeta ni un negro."""
        return self.card is None and not self.black


class EditSpec(_Model):
    style: str
    opening: Literal["best_shot", "title", "natural_sound"]
    items: list[EditItem]
    title: str | None = None
    subtitle: str | None = None
    idea: str | None = None  # la historia del montaje en una o dos frases
    motif: str | None = None  # qué se siembra al principio y dónde se recoge al final
    # la historia parte a parte sobre la canción: [{title, music, what, link}]; `music` es la parte de la canción
    # («Parte tranquila», «Subida», «El golpe», «Final») y `link` lo que la une con la siguiente (null en la última)
    spine: list[dict] | None = None
    motif_from: str | None = None  # uuid del plano donde se siembra el motivo
    motif_to: str | None = None  # uuid del plano donde se recoge
    # "steps": `bars` de los planos son pasos Corto/Normal/Largo (1, 2, 3 unidades, ver timeline.unit). Sin la marca es
    # un montaje de antes, donde `bars` eran compases reales: hay que pasarlo por timeline.normalize.
    lengths: Literal["steps"] | None = None


class TimelineItem(_Model):
    uuid: str
    pair_uuid: str | None = None
    kind: str
    t_in: float
    t_out: float
    src_in: float | None = None
    src_out: float | None = None
    src_limit: float | None = None  # hasta dónde llega el material limpio del clip (duración fija); sin él, el clip entero
    motion: dict = Field(default_factory=dict)
    transition_in: Literal["cut", "crossfade", "dip", "whip"] = "cut"
    accent: Literal["none", "punch", "flash"] = "none"
    natural_audio: float = 0.0
    speed: float = 1.0
    ramp: dict | None = None
    frame: list[float] | None = None
    # Como `card`, `silent` o `fade_black`, solo cuando hace falta (extras: se leen con getattr): la derecha de un par,
    # si es un vídeo, `pair_src_in`, `pair_src_out`, `pair_src_limit`, `pair_speed` y `pair_frame` (como los de la
    # izquierda); `pair_sound`, si el sonido (`natural_audio`) es el suyo


class Timeline(_Model):
    fps: int
    duration: float
    music_id: str
    music_offset: float
    items: list[TimelineItem]
    titles: list[dict] = Field(default_factory=list)
    fade_out: float = 0.0  # segundos de fundido a negro (imagen y música) al final


class Project(_Model):
    slug: str
    # el nombre del montaje en la app («Marruecos con amigos»): lo pone Claude y lo cambia la persona (`tm title`); el
    # slug sigue siendo el id (carpeta, URL, sesión). None en un montaje de antes: la app usa lo que escribió la persona
    title: str | None = None
    kind: Literal["trailer", "summary"]
    target_seconds: float
    resolution: Literal["1080p", "4k"] = "1080p"
    # la forma del vídeo, elegida al crearlo y fija: «vertical», 9:16 (historias de Instagram), sin 4K
    format: Literal["horizontal", "vertical"] = "horizontal"
    notes: str = ""
    source: Source
    assets: list[Asset] = Field(default_factory=list)
    music: list[MusicCandidate] = Field(default_factory=list)
    audio: list[AudioTrack] = Field(default_factory=list)  # otros audios además de la canción (`tm audio`)
    edit: EditSpec | None = None
    edit_rev: int = 0  # sube con cada cambio del montaje; `tm edit` rechaza un montaje.json de una revisión anterior
    timeline: Timeline | None = None
    renders: list[dict] = Field(default_factory=list)
    must_haves: list[dict] = Field(default_factory=list)  # lo que la persona quiere sí o sí: [{text, uuid?, window?}]
    pantry_ok: bool = False  # la persona dio por buena la despensa
    musts_searched: bool = False  # Claude ya ha buscado los imprescindibles
    musts_ok: bool = False  # la persona dio por buenos los imprescindibles
    musts_removed: list[str] = Field(default_factory=list)  # textos que la persona quitó: un guardado no los devuelve
    listen: list[dict] | None = None  # propuesta de Claude: [{uuid, why}]; None: aún no propuso; []: nada que escuchar
    listen_ok: bool = False  # la persona dio por buena la lista para escuchar
    flow: int = 0  # 0: de antes (sin aprobaciones guardadas); tm new crea los montajes con 2
    # paso aprobado por la persona (guion, board, style, draft) → hora
    approved: dict[str, str] = Field(default_factory=dict)
    step: str | None = None  # el paso de ahora, `_step`; save() lo escribe en cada guardado para que la app lo lea
    # «Volver a abrir» (tm.reopen): el paso que la persona ha vuelto a abrir, {step, at, was}, con `was` lo que había al
    # abrirlo (para contarle a Claude qué cambió al pulsar «Listo»); None si no hay ninguno abierto
    reopened: dict | None = None
    review: list[str] = Field(default_factory=list)  # pasos «a revisar» tras volver a abrir uno de antes, en orden
    # comentarios del borrador: [{id, version, t, text, by, at, sent, reply, resolved_in}] (tm.draft)
    comments: list[dict] = Field(default_factory=list)
    saved_photos: list[dict] = Field(default_factory=list)  # renders finales ya guardados en Fotos: [{at, path, saved}]


APPROVALS = ("guion", "board", "style", "draft")  # los pasos que avanzan por una aprobación de la persona, en orden


def now_at() -> str:
    """La hora de ahora en UTC con milisegundos, como `toISOString()` de la app: aprobaciones y renders."""
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def parse_at(value) -> datetime | None:
    """Una hora guardada, para compararla: las de ahora van en UTC con «Z»; las de los renders de antes, sin zona, en
    hora local. None si no se entiende."""
    if not isinstance(value, str) or not value:
        return None
    try:
        got = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return got if got.tzinfo else got.astimezone()


def _step(p: Project) -> str:
    """En qué paso va el montaje: el que la persona ha vuelto a abrir (`tm.reopen`), si hay uno; si no, `reached`."""
    if p.reopened and p.reopened.get("step"):
        return p.reopened["step"]
    return reached(p)


def reached(p: Project) -> str:
    """Hasta qué paso ha llegado el montaje, sin contar uno vuelto a abrir. Con `flow` 2, una vez elegida la canción
    nunca vuelve atrás: guion, storyboard, estilo y borrador avanzan por la aprobación guardada de la persona; el final,
    por un render final posterior a la aprobación del borrador."""
    qualities = {r.get("quality") for r in p.renders}
    if not p.assets:
        return "nuevo"
    if p.flow >= 2 and any(m.status == "chosen" for m in p.music):
        if p.edit is None:
            return "guion"
        for step in APPROVALS:
            if step not in p.approved:
                return step
        approved = parse_at(p.approved["draft"])
        later = [parse_at(r.get("at")) for r in p.renders if r.get("quality") == "final"]
        return "done" if approved and any(t and t > approved for t in later) else "final"
    if not p.pantry_ok and p.edit is None:
        return "material"  # un proyecto de antes, con montaje y sin despensa aprobada, sigue en su paso de siempre
    chosen = any(m.status == "chosen" for m in p.music)
    if p.edit is None and not chosen:  # un proyecto de antes (con montaje o con canción) no pasa por estos pasos
        if p.must_haves and not p.musts_ok:
            return "must"
        if not p.listen_ok:
            return "listen"
    if not chosen:
        return "music"
    if p.edit is None:
        return "guion"
    if p.timeline is None:
        return "board"
    if "draft" not in qualities:
        return "draft"
    return "done" if "final" in qualities else "final"


def _path(slug: str) -> Path:
    return config.project_dir(slug) / "project.json"


def _serialize(project: Project) -> str:
    # sin otros audios, `audio` no se escribe: project.json queda como antes de existir
    return project.model_dump_json(indent=2, exclude=None if project.audio else {"audio"})


def load(slug: str) -> Project:
    path = _path(slug)
    if not path.exists():
        raise FileNotFoundError(f"el proyecto '{slug}' no existe ({path})")
    return Project.model_validate_json(path.read_text())


def save(project: Project) -> Path:
    """Escritura atómica: o queda el archivo nuevo entero, o el anterior intacto. Escribe también el paso de ahora."""
    project.step = _step(project)
    path = _path(project.slug)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".project.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as fh:
            fh.write(_serialize(project))
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise
    return path


def montaje_path(slug: str) -> Path:
    return config.project_dir(slug) / "montaje.json"


def export_montaje(project: Project) -> None:
    """Reescribe <proyecto>/montaje.json con el montaje actual, como lo escribe Claude (EditSpec sin los valores por
    defecto) más `rev`. Quien llama tiene el cerrojo. Temporal y renombrado: nunca queda a medias."""
    if not project.edit:
        return
    data = {**project.edit.model_dump(mode="json", exclude_defaults=True), "rev": project.edit_rev}
    path = montaje_path(project.slug)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".montaje.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


_held: dict[Path, tuple[threading.RLock, list]] = {}  # carpeta -> (cerrojo de hilos, [fd, profundidad])
_held_guard = threading.Lock()


@contextmanager
def locked(slug: str) -> Iterator[None]:
    """Cerrojo exclusivo del proyecto (flock sobre <carpeta>/.lock), entre procesos y entre hilos.
    Reentrante: quien ya lo tiene puede volver a pedirlo."""
    folder = config.project_dir(slug)
    with _held_guard:
        tlock, state = _held.setdefault(folder, (threading.RLock(), [None, 0]))
    with tlock:
        if state[1] == 0:
            folder.mkdir(parents=True, exist_ok=True)
            fd = os.open(folder / ".lock", os.O_RDWR | os.O_CREAT, 0o644)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX)
            except BaseException:
                os.close(fd)
                raise
            state[0] = fd
        state[1] += 1
        try:
            yield
        finally:
            state[1] -= 1
            if state[1] == 0:
                os.close(state[0])  # cerrar el descriptor suelta el flock
                state[0] = None


def update(slug: str, fn: Callable[[Project], T]) -> T:
    """Carga, aplica `fn` y guarda, todo bajo el cerrojo: ninguna edición concurrente se pierde."""
    with locked(slug):
        project = load(slug)
        result = fn(project)
        save(project)
        return result
