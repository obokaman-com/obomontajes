"""tools/make-launcher.sh: OboMontajes.app abre la app con doble clic y, con obomontajes://start (el «Arrancar» de la página
sin servidor de la app instalada), arranca el servidor sin abrir otra pestaña."""
import os
import plistlib
import subprocess
import sys

import pytest

from tm.config import REPO

pytestmark = pytest.mark.skipif(sys.platform != "darwin", reason="osacompile es de macOS")


@pytest.fixture(scope="module")
def app(tmp_path_factory):
    dest = tmp_path_factory.mktemp("launcher") / "OboMontajes.app"
    # sin registrarla en Launch Services: una copia de prueba no debe quedarse con obomontajes://
    env = {**os.environ, "TM_LAUNCHER_NO_REGISTER": "1"}
    subprocess.run([str(REPO / "tools" / "make-launcher.sh"), str(dest)], check=True, env=env, capture_output=True)
    return dest


def test_the_app_claims_the_obomontajes_url_scheme_under_its_own_id(app):
    info = plistlib.loads((app / "Contents" / "Info.plist").read_bytes())
    assert info["CFBundleIdentifier"] == "local.obomontajes"
    (kind,) = info["CFBundleURLTypes"]
    assert kind["CFBundleURLSchemes"] == ["obomontajes"] and kind["CFBundleTypeRole"] == "Viewer"


def test_a_double_click_opens_the_app_and_obomontajes_start_only_starts_the_server(app):
    script = subprocess.run(["osadecompile", str(app / "Contents" / "Resources" / "Scripts" / "main.scpt")],
                            capture_output=True, text=True, check=True).stdout
    run, link = script.split("on open location")
    assert "uv run tm app >" in run and "--no-open" not in run
    assert "uv run tm app --no-open" in link


def test_the_app_is_signed_after_its_info_plist_changes(app):
    subprocess.run(["codesign", "--verify", "--strict", str(app)], check=True, capture_output=True)


def test_the_app_shows_the_montage_icon_not_the_generic_script_one(app):
    """osacompile deja `CFBundleIconName` apuntando al icono genérico de Assets.car, y macOS lo prefiere a
    `CFBundleIconFile`: sin quitarlo, la app sale con el icono de script aunque applet.icns sea el nuestro."""
    info = plistlib.loads((app / "Contents" / "Info.plist").read_bytes())
    res = app / "Contents" / "Resources"
    assert "CFBundleIconName" not in info and not (res / "Assets.car").exists()
    assert (res / f"{info['CFBundleIconFile']}.icns").read_bytes() == (REPO / "tools" / "OboMontajes.icns").read_bytes()


def test_every_size_of_the_icon_is_the_whole_drawing(tmp_path):
    """Cada tamaño del .icns es el dibujo entero reducido, no un recorte: el Dock usa los de 128 a 512."""
    import cv2
    import numpy as np
    out = tmp_path / "obo.iconset"
    subprocess.run(["iconutil", "-c", "iconset", "-o", str(out), str(REPO / "tools" / "OboMontajes.icns")], check=True)
    big = cv2.imread(str(out / "icon_512x512@2x.png"), cv2.IMREAD_UNCHANGED).astype(float)
    for png in out.glob("*.png"):
        img = cv2.imread(str(png), cv2.IMREAD_UNCHANGED).astype(float)
        if img.shape[0] < 64:  # tan pequeño, dos formas de reducir ya difieren tanto como un recorte
            continue
        want = cv2.resize(big, img.shape[1::-1], interpolation=cv2.INTER_AREA)
        assert np.abs(img - want).mean() < 10, png.name  # reducido con sips, hasta 4; los recortados daban 66-83
