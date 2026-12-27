import threading
import time
from pathlib import Path

import pytest

import hugin_stitch
import jobs

# signals between a test and waiting_fake_stitch, which runs on the jobs worker thread
# fake_stitch_started: fake -> test, the job is running now
# fake_stitch_can_finish: test -> fake, the fake can return now
# stitch_order: names of finished jobs, in the order they finished
fake_stitch_started = threading.Event()
fake_stitch_can_finish = threading.Event()
stitch_order = []


# both signals off and stitch_order empty, so each test starts clean
def reset_fake_stitch():
    fake_stitch_started.clear()
    fake_stitch_can_finish.clear()
    stitch_order.clear()


# same job data main.py gives add_job, but with no photos and an empty upload folder
def make_job_data(tmp_path, name):
    upload_dir = tmp_path / name
    upload_dir.mkdir()
    return {"paths": [], "orientations": None, "fov": None, "canvas_width": 8192,
            "out_jpg": Path("results") / f"{name}.jpg", "upload_dir": upload_dir}


# asks for the job every 10 ms until it has this status, fails after 5 s
def wait_for_status(job_id, status):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        job = jobs.get_job(job_id)
        if job["status"] == status:
            return job
        time.sleep(0.01)
    raise AssertionError(f"job {job_id} never reached {status}, last: {jobs.get_job(job_id)}")


# stands in for stitch_hugin: says it started, then waits until the test lets it finish
def waiting_fake_stitch(image_paths, output_jpeg, orientations, canvas_width, input_fov):
    hugin_stitch.current_step = "3/9 cpfind"
    fake_stitch_started.set()
    fake_stitch_can_finish.wait(5)
    stitch_order.append(output_jpeg.stem)


# stands in for stitch_hugin: fails at once, like a stitch with no control points
def failing_fake_stitch(image_paths, output_jpeg, orientations, canvas_width, input_fov):
    raise RuntimeError("cpfind found 0 control points")


# progress % from the step name = part of the 9 steps done before this step
@pytest.mark.parametrize("step, expected", [
    ("1/9 pto_gen", 0),
    ("3/9 cpfind", 22),
    ("5.5/9 geocpset", 50),
    ("9/9 enblend", 88),
])
def test_step_progress(step, expected):
    assert jobs.step_progress(step) == expected


# stitch without errors: job is done, has both addresses, upload folder is deleted
def test_job_finishes_with_view_url(tmp_path, monkeypatch):
    reset_fake_stitch()
    fake_stitch_can_finish.set()
    monkeypatch.setattr(hugin_stitch, "stitch_hugin", waiting_fake_stitch)
    data = make_job_data(tmp_path, "panorama_1")

    job = wait_for_status(jobs.add_job(data), "done")
    assert job["view_url"] == "/view/panorama_1"
    assert job["panorama_url"] == "/panoramas/panorama_1.jpg"
    assert job["progress"] == 100
    assert job["error"] is None
    assert not data["upload_dir"].exists()


# while the fake is stitching, the job shows running, its step and progress
def test_running_job_shows_its_current_step(tmp_path, monkeypatch):
    reset_fake_stitch()
    monkeypatch.setattr(hugin_stitch, "stitch_hugin", waiting_fake_stitch)
    job_id = jobs.add_job(make_job_data(tmp_path, "panorama_1"))
    assert fake_stitch_started.wait(5)

    job = jobs.get_job(job_id)
    assert job["status"] == "running"
    assert job["step"] == "3/9 cpfind"
    assert job["progress"] == 22

    fake_stitch_can_finish.set()
    wait_for_status(job_id, "done")


# stitch fails: job is failed, keeps the error, upload folder is still deleted
def test_failed_job_keeps_the_error(tmp_path, monkeypatch):
    monkeypatch.setattr(hugin_stitch, "stitch_hugin", failing_fake_stitch)
    data = make_job_data(tmp_path, "panorama_1")

    job = wait_for_status(jobs.add_job(data), "failed")
    assert job["error"] == "cpfind found 0 control points"
    assert job["view_url"] is None
    assert not data["upload_dir"].exists()


# 3 jobs: while the first runs the others wait, then they finish in the order they were added
def test_jobs_run_one_at_a_time_in_order(tmp_path, monkeypatch):
    reset_fake_stitch()
    monkeypatch.setattr(hugin_stitch, "stitch_hugin", waiting_fake_stitch)
    first = jobs.add_job(make_job_data(tmp_path, "first"))
    assert fake_stitch_started.wait(5)
    second = jobs.add_job(make_job_data(tmp_path, "second"))
    third = jobs.add_job(make_job_data(tmp_path, "third"))

    assert jobs.get_job(second)["status"] == "queued"
    assert jobs.get_job(third)["status"] == "queued"

    fake_stitch_can_finish.set()
    wait_for_status(third, "done")
    assert jobs.get_job(first)["status"] == "done"
    assert stitch_order == ["first", "second", "third"]


# job id that doesnt exist gives None
def test_unknown_job_is_none():
    assert jobs.get_job("does-not-exist") is None


# job counts by status for the admin page
def test_count_jobs(monkeypatch):
    monkeypatch.setattr(jobs, "all_jobs", {"a": {"status": "queued"},
                                           "b": {"status": "done"},
                                           "c": {"status": "done"}})
    assert jobs.count_jobs() == {"queued": 1, "running": 0, "done": 2, "failed": 0}
