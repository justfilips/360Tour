import sys

import pytest
from PIL import Image

import hugin_stitch
from hugin_stitch import (
    add_exclude_mask,
    apply_priors,
    check_tools,
    count_cps,
    find_missing_tools,
    flatten,
    nadir_mask_polygon,
    orientations_to_priors,
    run,
)

# small hugin project: 2 photos (i lines) and 2 control points (c lines)
PTO = ("p f2 w8192 h4096 v360\ni w3000 h4000 n\"a.jpg\"\ni w3000 h4000 n\"b.jpg\"\n"
       "c n0 N1 x1 y1 X2 Y2\nc n0 N1 x3 y3 X4 Y4\n")


# target directions -> hugin yaw, pitch, roll, 370 becomes 10, a missing direction stays None
def test_orientations_to_priors_reads_target_angles():
    priors = orientations_to_priors([{"yaw": 370, "pitch": 0}, None,
                                     {"yaw": 45, "pitch": -90}])
    assert priors == [(10.0, 0.0, 0.0), None, (45.0, -90.0, 0.0)]


# no directions sent -> no priors
@pytest.mark.parametrize("empty", [None, []])
def test_orientations_to_priors_without_data(empty):
    assert orientations_to_priors(empty) is None


# counts the control point lines in a project file
def test_count_cps(tmp_path):
    pto = tmp_path / "project.pto"
    pto.write_text(PTO)
    assert count_cps(pto) == 2


# mask line goes right after the photo it belongs to
def test_add_exclude_mask_goes_after_the_right_image(tmp_path):
    pto = tmp_path / "project.pto"
    pto.write_text(PTO)
    add_exclude_mask(pto, 1, [(0, 0), (10, 0), (10, 10)])
    lines = pto.read_text().splitlines()
    assert lines[3] == 'k i1 t0 p"0 0 10 0 10 10"'
    assert lines[2] == 'i w3000 h4000 n"b.jpg"'


# mask for a photo that isnt in the project -> file stays the same
def test_add_exclude_mask_ignores_missing_image(tmp_path):
    pto = tmp_path / "project.pto"
    pto.write_text(PTO)
    add_exclude_mask(pto, 5, [(0, 0), (1, 1), (2, 2)])
    assert pto.read_text() == PTO


# feet mask rectangle: 20-80 % of the width, 62-99 % of the height
def test_nadir_mask_polygon():
    assert nadir_mask_polygon(1000, 2000) == [(200, 1240), (800, 1240), (800, 1980), (200, 1980)]


# no priors -> project file is copied without changes
def test_apply_priors_without_priors_copies_the_file(tmp_path):
    src, dst = tmp_path / "in.pto", tmp_path / "out.pto"
    src.write_text(PTO)
    apply_priors(src, dst, None)
    assert dst.read_text() == PTO


# stitch stops with an error that names the missing hugin tool
def test_check_tools_lists_missing_tools(monkeypatch):
    monkeypatch.setattr(hugin_stitch.shutil, "which", lambda tool: None if tool == "nona" else "/bin/" + tool)
    with pytest.raises(RuntimeError, match="Missing: nona"):
        check_tools()


# command that exits with code 1 -> error (python stands in for a hugin tool)
def test_run_raises_when_the_command_fails(tmp_path):
    with pytest.raises(RuntimeError, match=r"Command failed \(1\)"):
        run([sys.executable, "-c", "raise SystemExit(1)"], tmp_path, "test")


# run() saves the step name, so the progress screen can show it
def test_run_remembers_the_current_step(tmp_path):
    run([sys.executable, "-c", "pass"], tmp_path, "3/9 cpfind")
    assert hugin_stitch.current_step == "3/9 cpfind"


# test image, alpha 0 = fully transparent
def make_tif(path, size, alpha=255):
    Image.new("RGBA", size, (200, 100, 50, alpha)).save(path)


# too tall, too short or too wide panorama -> 2:1 jpeg
@pytest.mark.parametrize("size, max_width, expected", [
    ((400, 300), 8192, (400, 200)),
    ((400, 150), 8192, (400, 200)),
    ((800, 400), 400, (400, 200)),
], ids=["too tall", "too short", "too wide"])
def test_flatten_makes_a_2_to_1_jpeg(tmp_path, size, max_width, expected):
    make_tif(tmp_path / "in.tif", size)
    flatten(tmp_path / "in.tif", tmp_path / "out.jpg", quality=90, max_width=max_width)
    with Image.open(tmp_path / "out.jpg") as out:
        assert out.size == expected
        assert out.mode == "RGB"


# transparent parts of the panorama become black
def test_flatten_turns_transparent_areas_black(tmp_path):
    make_tif(tmp_path / "in.tif", (200, 100), alpha=0)
    flatten(tmp_path / "in.tif", tmp_path / "out.jpg", quality=90, max_width=8192)
    with Image.open(tmp_path / "out.jpg") as out:
        assert max(out.getpixel((100, 50))) < 10


# stands in for shutil.which: every tool is installed except enblend
def only_enblend_missing(tool):
    if tool == "enblend":
        return None
    return "/bin/" + tool


# list of missing tools for the admin page
def test_find_missing_tools(monkeypatch):
    monkeypatch.setattr(hugin_stitch.shutil, "which", only_enblend_missing)
    assert find_missing_tools() == ["enblend"]
