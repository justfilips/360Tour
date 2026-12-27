import json
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import hugin_stitch
import main

# what main.py passed to the fake stitch, so the tests can check it
stitch_calls = []


# stands in for stitch_hugin: remembers its inputs and writes a fake jpeg instead of stitching
def fake_stitch_hugin(image_paths, output_jpeg, orientations, canvas_width, input_fov):
    stitch_calls.append({"image_paths": image_paths, "orientations": orientations,
                         "canvas_width": canvas_width, "input_fov": input_fov})
    output_jpeg.write_bytes(b"fake jpeg")


# stands in for stitch_hugin: fails at once, like a stitch with no control points
def broken_stitch_hugin(image_paths, output_jpeg, orientations, canvas_width, input_fov):
    raise RuntimeError("cpfind found 0 control points")


# test browser for the app, panoramas are saved in a temp folder instead of results
@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "RESULTS_DIR", tmp_path)
    return TestClient(main.app)


# tests that use this get fake_stitch_hugin instead of real hugin
@pytest.fixture
def fake_stitch(monkeypatch):
    stitch_calls.clear()
    monkeypatch.setattr(hugin_stitch, "stitch_hugin", fake_stitch_hugin)
    return stitch_calls


# asks /jobs/{id} every 10 ms until the job is done or failed, fails after 5 s
def wait_for_job(client, job_id):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        job = client.get(f"/jobs/{job_id}").json()
        if job["status"] in ("done", "failed"):
            return job
        time.sleep(0.01)
    raise AssertionError(f"job {job_id} did not finish, last: {job}")


# count fake photos, sent the same way the phone uploads them
def shots(count):
    return [("files", (f"img_{i:02d}.jpg", b"jpeg bytes", "image/jpeg")) for i in range(count)]


# target directions like the ones capture.js sends
def orientations(count=22):
    return [{"yaw": i * 45, "pitch": 0} for i in range(count)]


# form fields sent with the photos: directions and camera fov
def form(orientations_json=None, fov="65.5"):
    if orientations_json is None:
        orientations_json = json.dumps(orientations())
    return {"orientations": orientations_json, "fov": fov}


# home and capture pages open
@pytest.mark.parametrize("path", ["/", "/capture"])
def test_pages_load(client, path):
    response = client.get(path)
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")


# js files and images are served
def test_assets_are_served(client):
    assert client.get("/assets/js/landing.js").status_code == 200
    assert client.get("/assets/images/sample-360.jpg").status_code == 200


# viewer link for a panorama that doesnt exist -> home page
def test_unknown_photo_redirects_home(client):
    response = client.get("/view/does-not-exist", follow_redirects=False)
    assert response.status_code == 303
    assert response.headers["location"] == "/"


# 3 photos instead of 22 -> 400 and nothing is stitched
def test_stitch_needs_22_photos(client, fake_stitch):
    response = client.post("/stitch/hugin", files=shots(3))
    assert response.status_code == 400
    assert fake_stitch == []


# whole upload: 22 photos -> job done, panorama saved, stitch got the right inputs,
# upload folder deleted, viewer page opens
def test_stitch_job_saves_photo_and_opens_viewer(client, fake_stitch, tmp_path):
    data = form()
    data["cam_label"] = "back"
    response = client.post("/stitch/hugin", files=shots(22), data=data)
    assert response.status_code == 202

    job = wait_for_job(client, response.json()["job_id"])
    assert job["status"] == "done"
    assert job["progress"] == 100
    name = job["view_url"].removeprefix("/view/")
    assert job["panorama_url"] == f"/panoramas/{name}.jpg"
    assert (tmp_path / f"{name}.jpg").is_file()

    call = fake_stitch[0]
    assert len(call["image_paths"]) == 22
    assert call["orientations"] == orientations()
    assert call["input_fov"] == 65.5
    assert call["canvas_width"] == main.CANVAS_WIDTH
    upload_dir = Path(call["image_paths"][0]).parent
    assert not upload_dir.exists()

    viewer = client.get(job["view_url"])
    assert viewer.status_code == 200
    assert "Your 360 photo" in viewer.text


# 22 directions where photo 5 has no pitch
def without_pitch():
    data = orientations()
    del data[5]["pitch"]
    return json.dumps(data)


# 22 directions where photo 3 has this pitch
def with_value(value):
    data = orientations()
    data[3]["pitch"] = value
    return json.dumps(data)


# each bad directions or fov value -> 400 with its own message, nothing is stitched
@pytest.mark.parametrize("data, message", [
    (form(orientations_json="not json"), "not valid JSON"),
    (form(orientations_json='{"yaw": 0}'), "must be a JSON list"),
    (form(orientations_json=json.dumps(orientations(21))), "Expected 22 orientations, got 21"),
    (form(orientations_json=json.dumps([None] * 22)), "Orientation 0 needs numeric yaw and pitch"),
    (form(orientations_json=without_pitch()), "Orientation 5 needs numeric yaw and pitch"),
    (form(orientations_json=with_value("90")), "Orientation 3 needs numeric yaw and pitch"),
    (form(orientations_json=with_value(None)), "Orientation 3 needs numeric yaw and pitch"),
    ({"fov": "65.5"}, "Expected 22 orientations, got 0"),
    (form(fov="wide"), "fov must be a number"),
    (form(fov=""), "fov must be a number"),
    (form(fov="19.9"), "fov must be a number"),
    (form(fov="120.1"), "fov must be a number"),
])
def test_stitch_rejects_bad_orientations_and_fov(client, fake_stitch, data, message):
    response = client.post("/stitch/hugin", files=shots(22), data=data)
    assert response.status_code == 400
    assert message in response.json()["detail"]
    assert fake_stitch == []


# fov 20 and 120 are still allowed
def test_stitch_accepts_fov_limits(client, fake_stitch):
    for fov in ("20", "120"):
        response = client.post("/stitch/hugin", files=shots(22), data=form(fov=fov))
        assert response.status_code == 202
        assert wait_for_job(client, response.json()["job_id"])["status"] == "done"


# stitch fails -> job ends as failed with the error
def test_stitch_failure_ends_as_failed_job(client, monkeypatch):
    monkeypatch.setattr(hugin_stitch, "stitch_hugin", broken_stitch_hugin)
    response = client.post("/stitch/hugin", files=shots(22), data=form())
    assert response.status_code == 202

    job = wait_for_job(client, response.json()["job_id"])
    assert job["status"] == "failed"
    assert "cpfind found 0 control points" in job["error"]


# job id that doesnt exist -> 404
def test_unknown_job_returns_404(client):
    assert client.get("/jobs/does-not-exist").status_code == 404
