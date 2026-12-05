import json

import pytest
from fastapi.testclient import TestClient

import main


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "RESULTS_DIR", tmp_path)
    return TestClient(main.app)


@pytest.fixture
def fake_stitch(monkeypatch):
    calls = []

    def stitch(image_paths, output_jpeg, **options):
        calls.append({"image_paths": image_paths, **options})
        output_jpeg.write_bytes(b"fake jpeg")

    monkeypatch.setattr(main, "stitch_hugin", stitch)
    return calls


def shots(count):
    return [("files", (f"img_{i:02d}.jpg", b"jpeg bytes", "image/jpeg")) for i in range(count)]


@pytest.mark.parametrize("path", ["/", "/capture"])
def test_pages_load(client, path):
    response = client.get(path)
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")


def test_assets_are_served(client):
    assert client.get("/assets/js/landing.js").status_code == 200
    assert client.get("/assets/images/sample-360.jpg").status_code == 200


def test_unknown_photo_redirects_home(client):
    response = client.get("/view/does-not-exist", follow_redirects=False)
    assert response.status_code == 303
    assert response.headers["location"] == "/"


def test_stitch_needs_22_photos(client, fake_stitch):
    response = client.post("/stitch/hugin", files=shots(3))
    assert response.status_code == 400
    assert fake_stitch == []


def test_stitch_saves_photo_and_opens_viewer(client, fake_stitch, tmp_path):
    orientations = [{"alpha": i * 45, "beta": 90, "gamma": 0} for i in range(22)]
    response = client.post("/stitch/hugin", files=shots(22),
                           data={"orientations": json.dumps(orientations), "fov": "65.5", "cam_label": "back"})
    assert response.status_code == 200
    body = response.json()
    name = body["view_url"].removeprefix("/view/")
    assert body["panorama_url"] == f"/panoramas/{name}.jpg"
    assert (tmp_path / f"{name}.jpg").is_file()

    call = fake_stitch[0]
    assert len(call["image_paths"]) == 22
    assert call["orientations"] == orientations
    assert call["input_fov"] == 65.5
    assert call["canvas_width"] == main.CANVAS_WIDTH

    viewer = client.get(body["view_url"])
    assert viewer.status_code == 200
    assert "Your 360 photo" in viewer.text


def test_stitch_ignores_bad_fov_and_orientations(client, fake_stitch):
    response = client.post("/stitch/hugin", files=shots(22), data={"orientations": "not json", "fov": "wide"})
    assert response.status_code == 200
    assert fake_stitch[0]["orientations"] is None
    assert fake_stitch[0]["input_fov"] is None


def test_stitch_failure_returns_500(client, monkeypatch):
    def broken(**_):
        raise RuntimeError("cpfind found 0 control points")

    monkeypatch.setattr(main, "stitch_hugin", broken)
    response = client.post("/stitch/hugin", files=shots(22))
    assert response.status_code == 500
    assert "cpfind found 0 control points" in response.json()["detail"]
