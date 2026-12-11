"""Un montaje de antes, sin los campos del final «post-créditos» (tarjeta, `music_out`, silencio, `zoom`, «flash»):
la misma línea de tiempo, los mismos props del render y los mismos filtros de audio, byte a byte, que antes de
existir. La referencia (tests/fixtures/old_projects.json) se generó con el código de b0b214e:
`TM_GOLDEN_WRITE=1 uv run pytest tests/test_old_projects.py`."""
import hashlib
import json
import os

import numpy as np

from test_audio_tracks import _with_track
from test_timeline_bars import EPIC, _photo, _photos_with_bars, _project, _video, old_layout_project
from tm import config, timeline
from tm.project import EditItem

GOLDEN = config.REPO / "tests" / "fixtures" / "old_projects.json"


def _cases():
    pair = _project([EditItem(uuid="p0", bars=1), EditItem(uuid="p1", pair_with="p2", bars=2),
                     EditItem(uuid="v", bars=1, window=(1.0, 3.0), natural_audio=0.5), EditItem(uuid="p3", bars=3,
                                                                                                accent="none")],
                    [_photo(f"p{i}", i) for i in range(4)] + [_video("v", 8.0, 9)])
    return {
        "steps": _photos_with_bars([1, 2, 3, 1, 1, 2, 1, 3, 2, 1], hero=5),
        "pair_video": pair,
        "old_layout": old_layout_project(),
        "replace_cut": _with_track([1, 1, 1, 1, 1, 1, 2]),
        "replace_crossfade": _with_track([1, 1, 1, 1, 1, 1, 2], transition="crossfade"),
        "over": _with_track([1, 1, 1, 1, 1, 1], at={"shot": 2, "bar": 1}, mode="over", window=(1.0, 4.0)),
    }


def _fingerprint(p, tmp_path, monkeypatch) -> dict:
    from tm import render

    style = EPIC
    tl = timeline.build(p, style)
    p.timeline = tl
    monkeypatch.setattr(render, "style_for", lambda project: style)
    props = render.montage_props(p, "final", lambda m: {"file": f"{m.uuid}_{m.src_in}_{m.src_out}_{m.hold}",
                                                         "look": None, "size": (4000, 3000)}, "song.m4a")
    out = {"timeline": tl.model_dump_json(), "props": json.dumps(props, sort_keys=True)}
    if getattr(tl, "mix", None):
        calls = []

        def fake(cmd, **kw):
            calls.append(cmd)
            open(cmd[-1], "w").close()

        monkeypatch.setattr(render.subprocess, "run", fake)
        for m in p.music:
            m.path = f"/songs/{m.id}.wav"
        pub = tmp_path / f"pub{len(list(tmp_path.iterdir()))}"
        pub.mkdir()
        out["tracks"] = json.dumps(render._track_wavs(p, tl, pub), sort_keys=True)
        out["ffmpeg"] = json.dumps([c[c.index("-af") + 1] for c in calls])
        out["preview"] = json.dumps(render._preview_tracks(p, tl), sort_keys=True)
    return {k: hashlib.sha256(v.encode()).hexdigest() for k, v in out.items()}


def test_old_projects_are_byte_identical(tmp_path, monkeypatch):
    got = {name: _fingerprint(p, tmp_path, monkeypatch) for name, p in _cases().items()}
    if os.environ.get("TM_GOLDEN_WRITE"):
        GOLDEN.write_text(json.dumps(got, indent=1, sort_keys=True) + "\n")
    assert got == json.loads(GOLDEN.read_text())


def test_the_cases_do_not_reach_a_songs_tail():
    """Las canciones sintéticas acaban sonando fuerte hasta su último segundo: su final natural es el del archivo, y
    la rejilla es la de siempre (la cola, `natural_end`, no cambia nada aquí)."""
    for p in _cases().values():
        for m in p.music:
            a = m.analysis
            assert float(np.min(a.energy[-5:])) > 0.1
