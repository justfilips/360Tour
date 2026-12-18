import pytest
from fastapi.testclient import TestClient

import main


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(main, "ADMIN_PASSWORD", "right password")
    main.admin_tokens.clear()
    return TestClient(main.app, base_url="https://testserver")


def log_in(client, password):
    return client.post("/admin/login", data={"password": password}, follow_redirects=False)


def test_admin_page_sends_to_login_without_logging_in(client):
    response = client.get("/admin", follow_redirects=False)
    assert response.status_code == 303
    assert response.headers["location"] == "/admin/login"


def test_login_page_opens(client):
    response = client.get("/admin/login")
    assert response.status_code == 200
    assert "Log in" in response.text


def test_wrong_password_goes_back_to_login(client):
    response = log_in(client, "wrong password")
    assert response.status_code == 303
    assert response.headers["location"] == "/admin/login?wrong=1"
    assert "admin_token" not in response.cookies
    assert len(main.admin_tokens) == 0


def test_right_password_opens_admin_page(client):
    response = log_in(client, "right password")
    assert response.status_code == 303
    assert response.headers["location"] == "/admin"
    admin_page = client.get("/admin")
    assert admin_page.status_code == 200
    assert "Log out" in admin_page.text


def test_nobody_gets_in_when_no_password_is_set(client, monkeypatch):
    monkeypatch.setattr(main, "ADMIN_PASSWORD", "")
    response = log_in(client, "")
    assert response.headers["location"] == "/admin/login?wrong=1"


def test_made_up_token_does_not_open_admin_page(client):
    client.cookies.set("admin_token", "made up token")
    response = client.get("/admin", follow_redirects=False)
    assert response.headers["location"] == "/admin/login"


def test_logout_closes_admin_page(client):
    log_in(client, "right password")
    old_token = client.cookies.get("admin_token")
    client.post("/admin/logout", follow_redirects=False)
    assert old_token not in main.admin_tokens
    client.cookies.set("admin_token", old_token)
    response = client.get("/admin", follow_redirects=False)
    assert response.headers["location"] == "/admin/login"
