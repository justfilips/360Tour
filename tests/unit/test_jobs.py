import threading
import time
from pathlib import Path

import pytest

import hugin_stitch
import jobs

started = threading.Event()
release = threading.Event()
finished_names = []


def reset_fakes():
    started.clear()
    release.clear()
    finished_names.clear()


def make_data(tmp_path, name):
    upload_dir = tmp_path / name
    upload_dir.mkdir()
    return {"paths": [], "orientations": None, "fov": None, "canvas_width": 8192,
            "out_jpg": Path("results") / f"{name}.jpg", "upload_dir": upload_dir}


def wait_for(job_id, status):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        job = jobs.get_job(job_id)
        if job["status"] == status:
            return job
        time.sleep(0.01)
    raise AssertionError(f"job {job_id} never reached {status}, last: {jobs.get_job(job_id)}")


def slow_stitch(image_paths, output_jpeg, orientations, canvas_width, input_fov):
    hugin_stitch.current_step = "3/9 cpfind"
    started.set()
    release.wait(5)
    finished_names.append(output_jpeg.stem)


def broken_stitch(image_paths, output_jpeg, orientations, canvas_width, input_fov):
    raise RuntimeError("cpfind found 0 control points")


@pytest.mark.parametrize("step, expected", [
    ("1/9 pto_gen", 0),
    ("3/9 cpfind", 22),
    ("5.5/9 geocpset", 50),
    ("9/9 enblend", 88),
])
def test_step_progress(step, expected):
    assert jobs.step_progress(step) == expected


def test_job_finishes_with_view_url(tmp_path, monkeypatch):
    reset_fakes()
    release.set()
    monkeypatch.setattr(hugin_stitch, "stitch_hugin", slow_stitch)
    data = make_data(tmp_path, "panorama_1")

    job = wait_for(jobs.add_job(data), "done")
    assert job["view_url"] == "/view/panorama_1"
    assert job["panorama_url"] == "/panoramas/panorama_1.jpg"
    assert job["progress"] == 100
    assert job["error"] is None
    assert not data["upload_dir"].exists()


def test_running_job_shows_its_current_step(tmp_path, monkeypatch):
    reset_fakes()
    monkeypatch.setattr(hugin_stitch, "stitch_hugin", slow_stitch)
    job_id = jobs.add_job(make_data(tmp_path, "panorama_1"))
    assert started.wait(5)

    job = jobs.get_job(job_id)
    assert job["status"] == "running"
    assert job["step"] == "3/9 cpfind"
    assert job["progress"] == 22

    release.set()
    wait_for(job_id, "done")


def test_failed_job_keeps_the_error(tmp_path, monkeypatch):
    monkeypatch.setattr(hugin_stitch, "stitch_hugin", broken_stitch)
    data = make_data(tmp_path, "panorama_1")

    job = wait_for(jobs.add_job(data), "failed")
    assert job["error"] == "cpfind found 0 control points"
    assert job["view_url"] is None
    assert not data["upload_dir"].exists()


def test_jobs_run_one_at_a_time_in_order(tmp_path, monkeypatch):
    reset_fakes()
    monkeypatch.setattr(hugin_stitch, "stitch_hugin", slow_stitch)
    first = jobs.add_job(make_data(tmp_path, "first"))
    assert started.wait(5)
    second = jobs.add_job(make_data(tmp_path, "second"))
    third = jobs.add_job(make_data(tmp_path, "third"))

    assert jobs.get_job(second)["status"] == "queued"
    assert jobs.get_job(third)["status"] == "queued"

    release.set()
    wait_for(third, "done")
    assert jobs.get_job(first)["status"] == "done"
    assert finished_names == ["first", "second", "third"]


def test_unknown_job_is_none():
    assert jobs.get_job("does-not-exist") is None


def test_count_jobs(monkeypatch):
    monkeypatch.setattr(jobs, "all_jobs", {"a": {"status": "queued"},
                                           "b": {"status": "done"},
                                           "c": {"status": "done"}})
    assert jobs.count_jobs() == {"queued": 1, "running": 0, "done": 2, "failed": 0}
