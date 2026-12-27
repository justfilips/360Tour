import pytest
from fastapi.testclient import TestClient

import hugin_stitch
import jobs
import main


# test browser over https (the login cookie is https only), admin password is "right password"
@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(main, "ADMIN_PASSWORD", "right password")
    main.admin_tokens.clear()
    return TestClient(main.app, base_url="https://testserver")


# sends the login form like the login page does
def log_in(client, password):
    return client.post("/admin/login", data={"password": password}, follow_redirects=False)


# stands in for find_missing_tools: nona is missing
def nona_missing():
    return ["nona"]


# not logged in -> /admin goes to the login page
def test_admin_page_sends_to_login_without_logging_in(client):
    response = client.get("/admin", follow_redirects=False)
    assert response.status_code == 303
    assert response.headers["location"] == "/admin/login"


# login page opens
def test_login_page_opens(client):
    response = client.get("/admin/login")
    assert response.status_code == 200
    assert "Log in" in response.text


# wrong password -> back to login with the error, no cookie, no token saved
def test_wrong_password_goes_back_to_login(client):
    response = log_in(client, "wrong password")
    assert response.status_code == 303
    assert response.headers["location"] == "/admin/login?wrong=1"
    assert "admin_token" not in response.cookies
    assert len(main.admin_tokens) == 0


# right password -> admin page opens
def test_right_password_opens_admin_page(client):
    response = log_in(client, "right password")
    assert response.status_code == 303
    assert response.headers["location"] == "/admin"
    admin_page = client.get("/admin")
    assert admin_page.status_code == 200
    assert "Log out" in admin_page.text


# ADMIN_PASSWORD not set -> even an empty password doesnt get in
def test_nobody_gets_in_when_no_password_is_set(client, monkeypatch):
    monkeypatch.setattr(main, "ADMIN_PASSWORD", "")
    response = log_in(client, "")
    assert response.headers["location"] == "/admin/login?wrong=1"


# cookie with a made up token doesnt open the admin page
def test_made_up_token_does_not_open_admin_page(client):
    client.cookies.set("admin_token", "made up token")
    response = client.get("/admin", follow_redirects=False)
    assert response.headers["location"] == "/admin/login"


# after logout the old token doesnt work anymore
def test_logout_closes_admin_page(client):
    log_in(client, "right password")
    old_token = client.cookies.get("admin_token")
    client.post("/admin/logout", follow_redirects=False)
    assert old_token not in main.admin_tokens
    client.cookies.set("admin_token", old_token)
    response = client.get("/admin", follow_redirects=False)
    assert response.headers["location"] == "/admin/login"


# server status without logging in -> 401
def test_status_needs_login(client):
    response = client.get("/admin/status")
    assert response.status_code == 401


# server status: start time, missing tools, job counts, current step, free disk
def test_status_shows_tools_jobs_and_disk(client, monkeypatch):
    monkeypatch.setattr(hugin_stitch, "find_missing_tools", nona_missing)
    monkeypatch.setattr(hugin_stitch, "current_step", "3/9 cpfind")
    monkeypatch.setattr(jobs, "all_jobs", {"a": {"status": "running"},
                                           "b": {"status": "done"},
                                           "c": {"status": "failed"}})
    log_in(client, "right password")
    status = client.get("/admin/status").json()
    assert status["server_started"] == main.SERVER_STARTED
    assert status["missing_tools"] == ["nona"]
    assert status["jobs"] == {"queued": 0, "running": 1, "done": 1, "failed": 1}
    assert status["current_step"] == "3/9 cpfind"
    assert status["free_disk_gb"] > 0


# no job running -> no current step, even if the last job's step is still saved
def test_status_hides_last_step_when_nothing_runs(client, monkeypatch):
    monkeypatch.setattr(hugin_stitch, "current_step", "9/9 enblend")
    monkeypatch.setattr(jobs, "all_jobs", {"a": {"status": "done"}})
    log_in(client, "right password")
    status = client.get("/admin/status").json()
    assert status["current_step"] is None


# fake panorama file of the given size
def make_panorama(folder, name, size_bytes):
    panorama_path = folder / (name + ".jpg")
    panorama_path.write_bytes(b"x" * size_bytes)


# panorama list without logging in -> 401
def test_panorama_list_needs_login(client):
    response = client.get("/admin/panoramas")
    assert response.status_code == 401


# only .jpg files are listed, newest first, with size in MB
def test_panorama_list_is_newest_first(client, monkeypatch, tmp_path):
    monkeypatch.setattr(main, "RESULTS_DIR", tmp_path)
    make_panorama(tmp_path, "panorama_20261208_221349_348", 2_500_000)
    make_panorama(tmp_path, "panorama_20261214_010623_270", 7_500_000)
    (tmp_path / "notes.txt").write_text("not a panorama")
    log_in(client, "right password")
    panoramas = client.get("/admin/panoramas").json()
    assert len(panoramas) == 2
    assert panoramas[0]["name"] == "panorama_20261214_010623_270"
    assert panoramas[1]["name"] == "panorama_20261208_221349_348"
    assert panoramas[0]["size_mb"] == 7.5
    assert panoramas[1]["size_mb"] == 2.5


# no panoramas -> empty list
def test_panorama_list_is_empty_without_panoramas(client, monkeypatch, tmp_path):
    monkeypatch.setattr(main, "RESULTS_DIR", tmp_path)
    log_in(client, "right password")
    assert client.get("/admin/panoramas").json() == []


# delete without logging in -> 401 and the file stays
def test_delete_needs_login(client, monkeypatch, tmp_path):
    monkeypatch.setattr(main, "RESULTS_DIR", tmp_path)
    make_panorama(tmp_path, "panorama_20261214_010623_270", 10)
    response = client.delete("/admin/panoramas/panorama_20261214_010623_270")
    assert response.status_code == 401
    assert (tmp_path / "panorama_20261214_010623_270.jpg").is_file()


# delete removes only that panorama
def test_delete_removes_the_panorama(client, monkeypatch, tmp_path):
    monkeypatch.setattr(main, "RESULTS_DIR", tmp_path)
    make_panorama(tmp_path, "panorama_20261214_010623_270", 10)
    make_panorama(tmp_path, "panorama_20261208_221349_348", 10)
    log_in(client, "right password")
    response = client.delete("/admin/panoramas/panorama_20261214_010623_270")
    assert response.status_code == 200
    assert not (tmp_path / "panorama_20261214_010623_270.jpg").exists()
    assert (tmp_path / "panorama_20261208_221349_348.jpg").is_file()


# panorama that doesnt exist -> 404
def test_delete_unknown_panorama_is_404(client, monkeypatch, tmp_path):
    monkeypatch.setattr(main, "RESULTS_DIR", tmp_path)
    log_in(client, "right password")
    response = client.delete("/admin/panoramas/panorama_20990101_000000_000")
    assert response.status_code == 404


# a name like ..\secret cant delete files outside results
def test_delete_cannot_leave_the_results_folder(client, monkeypatch, tmp_path):
    results_dir = tmp_path / "results"
    results_dir.mkdir()
    monkeypatch.setattr(main, "RESULTS_DIR", results_dir)
    make_panorama(tmp_path, "secret", 10)
    log_in(client, "right password")
    response = client.delete("/admin/panoramas/..%5Csecret")  # %5C = \, so the name is "..\secret"
    assert response.status_code in (400, 404)
    assert (tmp_path / "secret.jpg").is_file()
