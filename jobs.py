"""
Stitch jobs: the phone gets a job id right away and asks for the status,
while one worker thread runs the stitches one at a time.
"""

import logging
import shutil
import uuid
from concurrent.futures import ThreadPoolExecutor

import hugin_stitch

logger = logging.getLogger(__name__)

all_jobs = {}  # job_id -> {"status", "step", "progress", "view_url", "panorama_url", "error"}
worker = ThreadPoolExecutor(max_workers=1)  # one thread, so only one stitch runs at a time


# input: step = "3/9 cpfind"
# output: 22 (percent done when this step starts, "1/9 pto_gen" gives 0)
def step_progress(step):
    numbers = step.split()[0]
    done, total = numbers.split("/")
    return int((float(done) - 1) / float(total) * 100)


# input: data = {"paths": ["C:/Temp/pano_uploads_ab12/img_00.jpg", ...],
# "orientations": [{"yaw": 0.0, "pitch": 0.0}, ...],
# "fov": 65.0, "canvas_width": 8192,
# "out_jpg": Path("results/panorama_20261210_141500_123.jpg"),
# "upload_dir": Path("C:/Temp/pano_uploads_ab12")}
# output: "9f86d081884c4d65a1b2c3d4e5f60718" (job id), the job waits in line for the worker
def add_job(data):
    job_id = uuid.uuid4().hex  # 32 random characters, nobody can guess someone else's job
    all_jobs[job_id] = {"status": "queued", "step": None, "progress": 0,
                        "view_url": None, "panorama_url": None, "error": None}
    # add this job to the worker's to-do list: when the worker is free, it runs run_job(job_id, data)
    # this line does not wait for the stitch, so the phone gets its job id right away
    worker.submit(run_job, job_id, data)
    return job_id


# input: job_id = "9f86d081884c4d65a1b2c3d4e5f60718"
# output: {"status": "running", "step": "3/9 cpfind", "progress": 22, ...}
# or None if there is no job with that id
def get_job(job_id):
    job = all_jobs.get(job_id)
    if job is None:
        return None
    job = dict(job)  # copy, so the stored job doesn't change
    step = hugin_stitch.current_step  # run() in hugin_stitch.py sets it before each tool
    if job["status"] == "running" and step is not None:
        job["step"] = step
        job["progress"] = step_progress(step)
    return job


# output: how many jobs have each status, e.g. {"queued": 1, "running": 1, "done": 5, "failed": 0}
def count_jobs():
    counts = {"queued": 0, "running": 0, "done": 0, "failed": 0}
    for job in list(all_jobs.values()):  # list() = copy, so a new job added meanwhile can't break the loop
        counts[job["status"]] += 1
    return counts


# input: job_id = "9f86d081884c4d65a1b2c3d4e5f60718", changes = {"status": "running"}
# output: none, replaces the job with an updated copy
# (one assignment, so get_job() never sees a half-updated job,
# e.g. status "done" but view_url still None)
def update_job(job_id, changes):
    new_job = dict(all_jobs[job_id])
    new_job.update(changes)
    all_jobs[job_id] = new_job


# runs on the worker thread, one job at a time
# input: job_id = "9f86d081884c4d65a1b2c3d4e5f60718", data = same dict as add_job()
# output: none, the job ends as "done" or "failed"
def run_job(job_id, data):
    hugin_stitch.current_step = None  # so we don't show the last job's step
    update_job(job_id, {"status": "running"})
    error = None
    try:
        hugin_stitch.stitch_hugin(image_paths=data["paths"], output_jpeg=data["out_jpg"],
                                  orientations=data["orientations"], canvas_width=data["canvas_width"],
                                  input_fov=data["fov"])
    except Exception as e:
        logger.exception("[job %s] failed", job_id)
        error = str(e)
    shutil.rmtree(data["upload_dir"], ignore_errors=True)  # deletes temp folder

    if error is None:
        out_jpg = data["out_jpg"]
        logger.info("[PANORAMA SAVED] -> %s", out_jpg)
        update_job(job_id, {"status": "done", "progress": 100,
                            "view_url": f"/view/{out_jpg.stem}",
                            "panorama_url": f"/panoramas/{out_jpg.name}"})
    else:
        update_job(job_id, {"status": "failed", "error": error})
