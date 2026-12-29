from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from fastapi.testclient import TestClient

from backend.main import create_app


def local_client(app):
    return TestClient(
        app,
        base_url="http://127.0.0.1:8000",
        client=("127.0.0.1", 50000),
        headers={"origin": "http://127.0.0.1:5173"},
    )


def post(client, endpoint, **payload):
    response = client.post(endpoint, json=payload)
    assert response.status_code == 200
    return response.json()


def create_team(client, name="Автор", team_name="Команда"):
    return post(client, "/api/teams", teamName=team_name, name=name)


def join(client, code, name="Коллега"):
    return post(client, "/api/join", code=code, name=name)


def card(client, text):
    return post(client, "/api/cards", text=text)


def vote(client, card_id, choice):
    response = client.put(f"/api/cards/{card_id}/vote", json={"vote": choice})
    return response.raise_for_status().json()


def state(client):
    return client.get("/api/state").raise_for_status().json()


def claim(client, card_id):
    return post(client, f"/api/cards/{card_id}/match/claim")


def assert_guest(snapshot):
    assert snapshot["team"] is None and snapshot["me"] is None
    assert snapshot["members"] == snapshot["cards"] == snapshot["pendingMatchIds"] == []
    assert not snapshot["ready"]
    assert snapshot["meetingNeeded"] is None


def test_invitation_and_names_are_bound_to_the_original_devices(tmp_path):
    app = create_app(tmp_path / "test.db")
    with (
        local_client(app) as owner,
        local_client(app) as member,
        local_client(app) as guest,
    ):
        assert_guest(state(owner))
        created = create_team(owner, "Искра", "  Маяк  ")
        team = created["team"]
        assert team["name"] == "Маяк" and team["ownerId"] == created["me"]["id"]
        assert not team["forced"]
        code = team["code"]
        assert len(code) == 12
        formatted = f"{code[:4]}-{code[4:8]} {code[8:]}".lower()
        joined = join(member, formatted, "Облако")
        assert joined["team"] == team
        assert len(joined["members"]) == 2
        for browser in (owner, member):
            assert_guest(post(browser, "/api/logout"))
            assert any(c.has_nonstandard_attr("HttpOnly") for c in browser.cookies.jar)

        for name in (" искра ", "ОБЛАКО"):
            data = {"code": code, "name": name}
            assert guest.post("/api/join", json=data).status_code == 409
        assert_guest(state(guest))
        assert join(owner, code, "ИСКРА")["me"]["id"] == team["ownerId"]
        assert join(member, code, "облако")["me"]["id"] == joined["me"]["id"]


def test_teams_are_isolated_even_with_matching_nicknames(tmp_path):
    app = create_app(tmp_path / "test.db")
    with local_client(app) as a, local_client(app) as b, local_client(app) as voter:
        team_a = create_team(a, team_name="Север")["team"]
        team_b = create_team(b, team_name="Юг")["team"]
        assert team_a["id"] != team_b["id"] and team_a["code"] != team_b["code"]
        member_id = join(voter, team_a["code"])["me"]["id"]
        item = card(a, "Нет плана")["cards"][0]["id"]
        vote(voter, item, "like")
        before = state(a)
        assert before["ready"] and before["pendingMatchIds"] == [item]
        isolated = state(b)
        assert len(isolated["members"]) == 1
        assert not isolated["cards"] and not isolated["pendingMatchIds"]
        assert (
            b.put(f"/api/cards/{item}/vote", json={"vote": "like"}).status_code == 404
        )
        assert b.post(f"/api/cards/{item}/match/claim", json={}).status_code == 404
        assert b.post(f"/api/members/{member_id}/remove", json={}).status_code == 404
        card(b, "Долгий релиз")
        assert state(a) == before


def test_author_can_correct_text_without_reopening_results(tmp_path, monkeypatch):
    monkeypatch.setenv("RETRO_MAX_CARDS", "1")
    app = create_app(tmp_path / "test.db")
    with local_client(app) as owner, local_client(app) as author:
        team = create_team(owner)["team"]
        join(author, team["code"])
        item = post(author, "/api/cards", text="Идея", category="idea")["cards"][0]
        endpoint = f"/api/cards/{item['id']}"
        voted = vote(owner, item["id"], "like")
        before = state(author)
        assert before["ready"] and before["pendingMatchIds"] == [item["id"]]
        payload = {"originalText": "Идея", "text": "  Новая формулировка  "}
        saved = author.patch(endpoint, json=payload, headers={"X-Round": "1"})
        for snapshot in (before, voted):
            snapshot["cards"][0]["text"] = "Новая формулировка"
        assert saved.raise_for_status().json() == before
        assert state(owner) == voted
        assert author.patch(endpoint, json=payload).json() == before
        assert claim(author, item["id"]) == {"claimed": True}
        stale = {**payload, "text": "Из старой вкладки"}
        assert author.patch(endpoint, json=stale).status_code == 409
        updated = {"originalText": "Новая формулировка", "text": "Итог"}
        result = author.patch(endpoint, json=updated).raise_for_status().json()
        assert result["pendingMatchIds"] == []
        assert result["cards"][0]["text"] == "Итог"
        assert claim(author, item["id"]) == {"claimed": False}


def test_edit_requires_active_author_in_current_team_and_round(tmp_path):
    app = create_app(tmp_path / "test.db")
    with (
        local_client(app) as owner,
        local_client(app) as author,
        local_client(app) as stranger,
    ):
        team = create_team(owner)["team"]
        member = join(author, team["code"])["me"]
        before = card(author, "Тема")
        endpoint = f"/api/cards/{before['cards'][0]['id']}"
        payload = {"originalText": "Тема", "text": "Правка"}
        assert stranger.patch(endpoint, json=payload).status_code == 401
        create_team(stranger, member["name"])
        assert stranger.patch(endpoint, json=payload).status_code == 404
        assert owner.patch(endpoint, json=payload).status_code == 403
        for key in ("X-User-Id", "X-Team-Id", "X-Round"):
            response = author.patch(endpoint, json=payload, headers={key: "999"})
            assert response.status_code == 409
        assert state(author) == before
        after = post(owner, f"/api/members/{member['id']}/remove")
        assert author.patch(endpoint, json=payload).status_code == 401
        join(author, after["team"]["code"], member["name"])
        assert author.patch(endpoint, json=payload).status_code == 403
        post(owner, "/api/rounds", round=1)
        assert author.patch(endpoint, json=payload).status_code == 404
        assert state(owner)["cards"] == []


def test_card_edits_only_accept_text_and_share_a_per_author_limit(
    tmp_path, monkeypatch
):
    monkeypatch.setenv("RETRO_CARDS_PER_MINUTE", "2")
    app = create_app(tmp_path / "test.db")
    with local_client(app) as author:
        create_team(author)
        card(author, "Раз")
        first, second = card(author, "Два")["cards"]
        path = f"/api/cards/{first['id']}"
        payload = {"originalText": "Раз", "text": "Правка"}
        for extra in (
            {"text": "  "},
            {"text": "а" * 501},
            {"text": "а\x00б"},
            {"category": "good"},
            {"authorId": 2},
        ):
            assert author.patch(path, json={**payload, **extra}).status_code == 422
        assert author.patch(path, json=payload).status_code == 200
        assert author.patch(path, json=payload).status_code == 200
        response = author.patch(
            f"/api/cards/{second['id']}", json={**payload, "originalText": "Два"}
        )
        assert response.status_code == 429
        assert state(author)["cards"][1] == second


def test_only_owner_can_manage_members_and_start_discussion(tmp_path):
    app = create_app(tmp_path / "test.db")
    with (
        local_client(app) as owner,
        local_client(app) as member,
        local_client(app) as guest,
    ):
        team = create_team(owner)["team"]
        join(member, team["code"])
        remove_owner = f"/api/members/{team['ownerId']}/remove"
        assert owner.post(remove_owner, json={}).status_code == 409
        assert owner.post("/api/discussion", json={}).status_code == 409
        first = card(owner, "Нет ревью")["cards"][0]["id"]
        card(member, "Долгая сборка")
        vote(member, first, "like")
        for endpoint in (remove_owner, "/api/discussion"):
            assert guest.post(endpoint, json={}).status_code == 401
            assert member.post(endpoint, json={}).status_code == 403
        assert not state(owner)["ready"]

        started = post(owner, "/api/discussion")
        assert started["ready"] and started["team"]["forced"]
        assert started["meetingNeeded"] is True
        assert [c["likes"] for c in started["cards"]] == [1, 0]
        assert state(member)["ready"]
        reopened = join(guest, team["code"], "Новый")
        assert not reopened["ready"] and not reopened["team"]["forced"]
        assert reopened["meetingNeeded"] is None
        assert all(c["likes"] is None for c in state(member)["cards"])
        assert post(owner, "/api/discussion")["ready"]
        reopened = card(member, "Ещё тема")
        assert not reopened["ready"] and not reopened["team"]["forced"]


def test_new_round_resets_only_the_owners_team_and_preserves_members(tmp_path):
    app = create_app(tmp_path / "test.db")
    with (
        local_client(app) as owner,
        local_client(app) as member,
        local_client(app) as other,
    ):
        created = create_team(owner)
        team = created["team"]
        assert team["round"] == 1
        joined = join(member, team["code"])
        old_id = card(owner, "Старая тема")["cards"][0]["id"]
        card(member, "Ещё тема")
        vote(member, old_id, "like")
        before = post(owner, "/api/discussion")
        assert before["team"]["forced"] and before["pendingMatchIds"] == [old_id]

        assert other.post("/api/rounds", json={"round": 1}).status_code == 401
        assert member.post("/api/rounds", json={"round": 1}).status_code == 403
        assert state(owner) == before
        create_team(other, team_name="Другая")
        unrelated = card(other, "Чужая тема")

        started = post(owner, "/api/rounds", round=1)
        assert state(other) == unrelated
        assert state(owner) == started
        assert started["me"] == created["me"]
        assert started["team"] == {**team, "round": 2, "forced": False}
        assert started["members"] == joined["members"]
        assert all(m["remaining"] == 0 for m in started["members"])
        assert started["cards"] == started["pendingMatchIds"] == []
        assert not started["ready"]
        assert started["meetingNeeded"] is None
        assert state(member) == {**started, "me": joined["me"]}
        assert owner.post("/api/discussion", json={}).status_code == 409

        fresh = card(owner, "Новая тема")["cards"][0]
        assert fresh["id"] != old_id and fresh["vote"] is None
        assert (
            member.put(f"/api/cards/{old_id}/vote", json={"vote": "like"}).status_code
            == 404
        )
        assert (
            owner.post(f"/api/cards/{old_id}/match/claim", json={}).status_code == 404
        )
        voted = vote(member, fresh["id"], "like")
        assert voted["ready"] and voted["cards"][0]["likes"] == 1
        assert state(owner)["pendingMatchIds"] == [fresh["id"]]
        assert claim(owner, fresh["id"]) == {"claimed": True}


def test_old_tab_cannot_change_a_new_round_in_progress(tmp_path):
    app = create_app(tmp_path / "test.db")
    with local_client(app) as owner, local_client(app) as member:
        join(member, create_team(owner)["team"]["code"])
        assert not card(member, "Без оценки")["ready"]
        post(owner, "/api/rounds", round=1)
        before = card(owner, "Текущая тема")
        stale = {"X-Round": "1"}
        assert owner.post("/api/rounds", json={"round": 1}).status_code == 409
        assert owner.post("/api/discussion", headers=stale, json={}).status_code == 409
        assert (
            member.post(
                "/api/cards", headers=stale, json={"text": "Черновик"}
            ).status_code
            == 409
        )
        assert state(owner) == before
        current = owner.post("/api/discussion", headers={"X-Round": "2"}, json={})
        assert current.raise_for_status().json()["team"]["forced"]


def assert_throttled(response, period):
    assert response.status_code == 429
    assert 0 < int(response.headers["retry-after"]) <= period
    assert "Попробуйте через" in response.json()["detail"]
    assert response.headers["cache-control"] == "no-store"


def test_entry_rate_limits_ignore_spoofed_headers_and_count_failed_joins(
    tmp_path, monkeypatch
):
    monkeypatch.setenv("RETRO_TEAMS_PER_HOUR", "1")
    monkeypatch.setenv("RETRO_JOINS_PER_MINUTE", "1")
    path = tmp_path / "test.db"
    app = create_app(path)
    with local_client(app) as owner, local_client(app) as guest:
        original = create_team(owner)
        code = original["team"]["code"]
        guest.headers["X-Forwarded-For"] = "192.0.2.1"
        request = {"name": "Участник", "teamName": "Другая"}
        assert_throttled(guest.post("/api/teams", json=request), 3600)
        guest.headers["X-Forwarded-For"] = "192.0.2.2"
        failed = guest.post("/api/join", json={"name": "Я", "code": "?"})
        assert failed.status_code == 404
        assert_throttled(guest.post("/api/join", json={"name": "Я", "code": code}), 60)
        assert_guest(state(guest))
        assert state(owner) == original
    with local_client(create_app(path)) as restarted:
        assert len(join(restarted, code)["members"]) == 2


def test_card_limit_follows_member_across_logins_but_not_other_members(
    tmp_path, monkeypatch
):
    monkeypatch.setenv("RETRO_CARDS_PER_MINUTE", "1")
    app = create_app(tmp_path / "test.db")
    with local_client(app) as owner, local_client(app) as member:
        code = create_team(owner)["team"]["code"]
        join(member, code)
        card(owner, "Первая")
        post(owner, "/api/logout")
        join(owner, code, "Автор")
        assert_throttled(owner.post("/api/cards", json={"text": "Лишняя"}), 60)
        assert len(card(member, "Вторая")["cards"]) == 2


def test_vote_limit_spans_card_ids_and_round_limit_is_reserved_for_owner(
    tmp_path, monkeypatch
):
    monkeypatch.setenv("RETRO_VOTES_PER_MINUTE", "1")
    monkeypatch.setenv("RETRO_ROUNDS_PER_HOUR", "1")
    app = create_app(tmp_path / "test.db")
    with local_client(app) as owner, local_client(app) as member:
        join(member, create_team(owner)["team"]["code"])
        card(owner, "Первая")
        first, second = card(owner, "Вторая")["cards"]
        vote(member, first["id"], "like")
        endpoint = f"/api/cards/{second['id']}/vote"
        assert_throttled(member.put(endpoint, json={"vote": "like"}), 60)
        assert state(member)["cards"][1]["vote"] is None
        assert member.post("/api/rounds", json={"round": 1}).status_code == 403
        post(owner, "/api/rounds", round=1)
        current = card(owner, "Третья")
        assert current["cards"][0]["id"] > second["id"]
        assert_throttled(owner.post("/api/rounds", json={"round": 2}), 3600)
        assert state(owner) == current


def test_two_tabs_start_only_one_round_even_on_an_empty_board(tmp_path):
    app = create_app(tmp_path / "test.db")
    with local_client(app) as owner, local_client(app) as tab:
        create_team(owner)
        tab.cookies.update(owner.cookies)
        barrier = Barrier(2, timeout=5)

        def start(client):
            barrier.wait()
            return client.post("/api/rounds", json={"round": 1}).status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            assert sorted(pool.map(start, [owner, tab])) == [200, 409]
        assert state(owner)["team"]["round"] == 2
        assert post(owner, "/api/rounds", round=2)["team"]["round"] == 3


def test_round_and_original_invitation_survive_restart(tmp_path):
    db = tmp_path / "test.db"
    app = create_app(db)
    with local_client(app) as owner, local_client(app) as member:
        code = create_team(owner)["team"]["code"]
        join(member, code)
        card(owner, "Прошлый раунд")
        post(owner, "/api/rounds", round=1)
        expected = card(member, "Текущий раунд")
        post(member, "/api/logout")
        device = member.cookies

    with local_client(create_app(db)) as returning:
        returning.cookies.update(device)
        assert join(returning, code) == expected


def test_removal_revokes_session_rotates_code_and_preserves_contributions(tmp_path):
    app = create_app(tmp_path / "test.db")
    with (
        local_client(app) as owner,
        local_client(app) as member,
        local_client(app) as third,
    ):
        code = create_team(owner)["team"]["code"]
        removed_id = join(member, code)["me"]["id"]
        join(third, code, "Искра")
        first = card(owner, "Сломаны тесты")["cards"][0]["id"]
        second = card(member, "Много встреч")["cards"][1]["id"]
        last = card(third, "Нет доступа")["cards"][2]["id"]
        vote(member, first, "like")
        vote(owner, second, "like")
        vote(owner, last, "dislike")
        vote(third, first, "dislike")
        assert not vote(third, second, "dislike")["ready"]

        updated = post(owner, f"/api/members/{removed_id}/remove")
        assert updated["ready"] and not updated["team"]["forced"]
        assert removed_id not in {m["id"] for m in updated["members"]}
        assert updated["cards"][1]["authorId"] == removed_id
        assert [c["likes"] for c in updated["cards"]] == [1, 1, 0]
        assert_guest(state(member))
        assert member.post("/api/cards", json={"text": "Текст"}).status_code == 401
        new_code = updated["team"]["code"]
        assert new_code != code and state(third)["team"]["code"] == new_code
        assert (
            member.post("/api/join", json={"code": code, "name": "Новый"}).status_code
            == 404
        )
        rejoined = join(member, new_code)
        assert rejoined["me"]["id"] != removed_id
        assert not rejoined["ready"]


def test_only_author_can_claim_the_first_like_once(tmp_path):
    app = create_app(tmp_path / "test.db")
    with (
        local_client(app) as owner,
        local_client(app) as voter,
        local_client(app) as other,
    ):
        code = create_team(owner)["team"]["code"]
        join(voter, code)
        item = card(owner, "Очередь на ревью")["cards"][0]["id"]
        card(owner, "Долгая сборка")
        endpoint = f"/api/cards/{item}/match/claim"
        assert claim(owner, item) == {"claimed": False}
        assert vote(voter, item, "like")["pendingMatchIds"] == []
        assert state(other)["pendingMatchIds"] == []
        assert other.post(endpoint, json={}).status_code == 401
        assert voter.post(endpoint, json={}).status_code in (403, 404)

        pending = state(owner)
        assert not pending["ready"] and pending["pendingMatchIds"] == [item]
        assert all(c["likes"] is None for c in pending["cards"])
        other.cookies.update(owner.cookies)
        assert state(other)["pendingMatchIds"] == [item]
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda client: claim(client, item), [owner, other]))
        assert results.count({"claimed": True}) == 1
        assert results.count({"claimed": False}) == 1

        vote(voter, item, "dislike")
        vote(voter, item, "like")
        assert state(owner)["pendingMatchIds"] == []
        other.cookies.clear()
        join(other, code, "Ещё участник")
        vote(other, item, "like")
        assert state(owner)["pendingMatchIds"] == []
        assert claim(owner, item) == {"claimed": False}


def test_no_pending_match_without_current_likes(tmp_path):
    app = create_app(tmp_path / "test.db")
    with local_client(app) as owner, local_client(app) as voter:
        join(voter, create_team(owner)["team"]["code"])
        item = card(owner, "Нет стенда")["cards"][0]["id"]
        vote(voter, item, "dislike")
        assert state(owner)["pendingMatchIds"] == []
        vote(voter, item, "like")
        assert state(owner)["pendingMatchIds"] == [item]
        vote(voter, item, "dislike")
        assert state(owner)["pendingMatchIds"] == []
        assert claim(owner, item) == {"claimed": False}


def test_each_match_survives_restart_until_claimed(tmp_path):
    db = tmp_path / "test.db"
    app = create_app(db)
    with local_client(app) as owner, local_client(app) as voter:
        code = create_team(owner)["team"]["code"]
        join(voter, code)
        card(owner, "Частые встречи")
        first, second = [c["id"] for c in card(owner, "Нет плана")["cards"]]
        vote(voter, second, "like")
        vote(voter, first, "like")
        assert sorted(state(owner)["pendingMatchIds"]) == [first, second]
        assert claim(owner, second) == {"claimed": True}
        post(owner, "/api/logout")
        device = owner.cookies

    with local_client(create_app(db)) as owner:
        owner.cookies.update(device)
        assert join(owner, code, "Автор")["pendingMatchIds"] == [first]
        assert claim(owner, second) == {"claimed": False}
        assert claim(owner, first) == {"claimed": True}
        assert state(owner)["pendingMatchIds"] == []


def test_categories_share_one_deck_and_meeting_follows_current_votes(tmp_path):
    app = create_app(tmp_path / "test.db")
    with local_client(app) as owner, local_client(app) as member:
        created = create_team(owner)
        assert created["meetingNeeded"] is None
        joined = join(member, created["team"]["code"])
        assert joined["meetingNeeded"] is None
        # A client that predates categories can still post a problem.
        problem = card(owner, "Сборка")["cards"][0]
        assert problem["category"] == "problem"
        post(member, "/api/cards", text="Помогли с ревью", category="good")
        deck = post(owner, "/api/cards", text="Парное ревью", category="idea")
        assert [c["category"] for c in deck["cards"]] == ["problem", "good", "idea"]
        assert [m["remaining"] for m in deck["members"]] == [1, 2]
        _, good, idea = deck["cards"]
        assert good["authorId"] == joined["me"]["id"]
        assert idea["authorId"] == created["me"]["id"]
        vote(member, problem["id"], "dislike")
        partial = vote(member, idea["id"], "like")
        assert partial["meetingNeeded"] is state(owner)["meetingNeeded"] is None
        assert not partial["ready"] and all(
            c["likes"] is None for c in partial["cards"]
        )
        complete = vote(owner, good["id"], "like")
        assert complete["ready"] and complete["meetingNeeded"] is True
        assert [c["likes"] for c in complete["cards"]] == [0, 1, 1]
        assert state(member)["pendingMatchIds"] == [good["id"]]
        assert vote(member, idea["id"], "dislike")["meetingNeeded"] is False
        assert vote(owner, good["id"], "dislike")["meetingNeeded"] is False
        assert vote(member, problem["id"], "like")["meetingNeeded"] is True
        assert card(owner, "Новое препятствие")["meetingNeeded"] is None


def test_forced_results_do_not_treat_missing_votes_as_rejection(tmp_path):
    app = create_app(tmp_path / "test.db")
    with local_client(app) as owner, local_client(app) as member:
        code = create_team(owner)["team"]["code"]
        good = post(owner, "/api/cards", text="Быстрый релиз", category="good")[
            "cards"
        ][0]
        assert post(owner, "/api/discussion")["meetingNeeded"] is None
        join(member, code)
        idea = post(owner, "/api/cards", text="Убрать ручной шаг", category="idea")[
            "cards"
        ][1]
        vote(member, good["id"], "like")
        early = post(owner, "/api/discussion")
        assert early["ready"] and early["team"]["forced"]
        assert early["cards"][0]["likes"] == 1
        assert early["meetingNeeded"] is None
        assert vote(member, idea["id"], "dislike")["meetingNeeded"] is False
        assert state(owner)["meetingNeeded"] is False


def test_two_users_must_vote_on_each_others_cards(tmp_path):
    app = create_app(tmp_path / "test.db")
    with local_client(app) as anna, local_client(app) as max:
        author = create_team(anna, "  Анна  ")["me"]
        first = card(anna, "  Долго ждать ревью  ")
        assert not first["ready"]
        issue = first["cards"][0]
        assert issue["authorId"] == author["id"]
        assert issue["text"] == "Долго ждать ревью"

        assert state(max)["cards"] == []
        assert join(max, first["team"]["code"], "Макс")["team"] == first["team"]
        second = card(max, "Не хватает тестов")["cards"][1]
        partial = vote(max, issue["id"], "like")
        assert not partial["ready"]
        assert all(c["likes"] is None for c in partial["cards"])
        assert {m["name"]: m["remaining"] for m in partial["members"]} == {
            "Анна": 1,
            "Макс": 0,
        }

        result = vote(anna, second["id"], "dislike")
        assert result["ready"] and state(max)["ready"]
        assert [c["likes"] for c in result["cards"]] == [1, 0]
        assert [c["vote"] for c in result["cards"]] == [None, "dislike"]
        assert [c["vote"] for c in state(max)["cards"]] == ["like", None]


def test_new_members_and_cards_reopen_voting(tmp_path):
    app = create_app(tmp_path / "test.db")
    with local_client(app) as a, local_client(app) as b, local_client(app) as c:
        code = create_team(a, "А")["team"]["code"]
        assert not join(b, code, "Б")["ready"]
        first = card(a, "Долгие созвоны")["cards"][0]["id"]
        assert vote(b, first, "like")["ready"]
        assert not join(c, code, "В")["ready"]
        assert state(a)["cards"][0]["likes"] is None
        assert vote(c, first, "like")["cards"][0]["likes"] == 2
        assert vote(c, first, "like")["cards"][0]["likes"] == 2
        assert vote(c, first, "dislike")["cards"][0]["likes"] == 1

        reopened = card(c, "Нестабильная сборка")
        assert not reopened["ready"] and reopened["team"]["round"] == 1
        second = reopened["cards"][1]["id"]
        assert not vote(b, second, "dislike")["ready"]
        done = vote(a, second, "dislike")
        assert done["ready"]
        assert [item["likes"] for item in done["cards"]] == [1, 0]


def test_initial_deck_is_personal_and_resets_only_in_a_new_round(tmp_path):
    app = create_app(tmp_path / "test.db")
    with local_client(app) as owner, local_client(app) as a, local_client(app) as b:
        code = create_team(owner)["team"]["code"]
        join(a, code, "А")
        join(b, code, "Б")
        first = card(owner, "Сборка")["cards"][0]["id"]
        second = card(owner, "Стенд")["cards"][1]["id"]
        assert not vote(a, first, "like")["initialDeckDone"]
        assert not post(owner, "/api/discussion")["initialDeckDone"]
        assert not state(b)["initialDeckDone"]
        done = vote(a, second, "dislike")
        assert done["initialDeckDone"] and state(a)["initialDeckDone"]
        assert not state(owner)["initialDeckDone"]

        post(owner, "/api/cards", text="Автоматизировать", category="idea")
        post(owner, "/api/cards", text="Быстрый релиз", category="good")
        assert vote(a, first, "dislike")["initialDeckDone"]
        assert not state(b)["initialDeckDone"]
        assert not state(owner)["initialDeckDone"]
        post(owner, "/api/rounds", round=1)
        assert not state(a)["initialDeckDone"]


def test_votes_and_members_survive_logout_and_restart(tmp_path):
    db = tmp_path / "test.db"
    app = create_app(db)
    with local_client(app) as owner, local_client(app) as client:
        code = create_team(owner)["team"]["code"]
        issue = card(owner, "Просроченная задача")["cards"][0]
        user = join(client, code, "Макс")["me"]
        vote(client, issue["id"], "like")
        assert_guest(post(client, "/api/logout"))
        assert_guest(state(client))
        device = client.cookies

    with local_client(create_app(db)) as client:
        client.cookies.update(device)
        restored = join(client, code, " макс ")
        assert restored["me"]["id"] == user["id"]
        assert restored["initialDeckDone"]
        assert restored["ready"] and len(restored["members"]) == 2
        assert restored["cards"] == [{**issue, "vote": "like", "likes": 1}]


def test_rejected_requests_leave_the_board_unchanged(tmp_path):
    app = create_app(tmp_path / "test.db")
    with local_client(app) as owner, local_client(app) as guest:
        for name in ("  ", "я" * 33):
            data = {"teamName": "Новая", "name": name}
            assert owner.post("/api/teams", json=data).status_code == 422
        code = create_team(owner)["team"]["code"]
        for text in ("\t", "я" * 501):
            assert owner.post("/api/cards", json={"text": text}).status_code == 422
        for category in (None, "", "other", "GOOD", 1, ["idea"]):
            payload = {"text": "Тема", "category": category}
            assert owner.post("/api/cards", json=payload).status_code == 422
        assert state(owner)["cards"] == []
        original = card(owner, "Нет документации")
        endpoint = f"/api/cards/{original['cards'][0]['id']}/vote"
        assert owner.put(endpoint, json={"vote": "like"}).status_code == 403
        assert guest.put(endpoint, json={"vote": "like"}).status_code == 401
        assert guest.post("/api/cards", json={"text": "Текст"}).status_code == 401
        assert state(owner) == original
        before = join(guest, code)
        assert guest.put(endpoint, json={"vote": "skip"}).status_code == 422
        assert (
            guest.put("/api/cards/999/vote", json={"vote": "like"}).status_code == 404
        )
        assert state(guest) == before


def test_local_json_only_and_session_identity(tmp_path):
    with local_client(create_app(tmp_path / "test.db")) as client:
        endpoint = "/api/teams"
        data = {"teamName": "Новая", "name": "Я"}
        assert (
            client.post(
                endpoint, json=data, headers={"origin": "http://example.org"}
            ).status_code
            == 403
        )
        assert client.post(endpoint, data=data).status_code == 415
        assert client.post("/api/login", json={"name": "Я"}).status_code == 404
        create_team(client)
        response = client.post("/api/cards", json={"authorId": 2, "text": "Тема"})
        assert response.status_code == 422
        assert state(client)["cards"] == []


@pytest.mark.parametrize("choice", ["like", "dislike"])
def test_solutions_link_only_to_problems_in_current_results(tmp_path, choice):
    app = create_app(tmp_path / "test.db")
    with (
        local_client(app) as owner,
        local_client(app) as other,
        local_client(app) as peer,
    ):
        team = create_team(owner)["team"]
        join(peer, team["code"])
        create_team(other, team_name="Другая")
        problem = card(owner, "Слишком долго ждём ревью")["cards"][0]["id"]
        good = post(owner, "/api/cards", category="good", text="Хорошая сборка")[
            "cards"
        ][-1]["id"]
        solution = {
            "text": "Ревью по очереди",
            "category": "idea",
            "problemId": problem,
        }
        assert peer.post("/api/cards", json=solution).status_code == 409
        vote(peer, good, "like")
        results = vote(peer, problem, choice)
        assert results["ready"] and results["meetingNeeded"] is (choice == "like")
        assert other.post("/api/cards", json=solution).status_code == 404
        assert (
            peer.post("/api/cards", json={**solution, "problemId": good}).status_code
            == 409
        )
        assert (
            peer.post(
                "/api/cards", json={**solution, "category": "problem"}
            ).status_code
            == 409
        )
        for invalid in (False, 0, "1", 2**63):
            assert (
                owner.post(
                    "/api/cards", json={**solution, "problemId": invalid}
                ).status_code
                == 422
            )
        new = post(peer, "/api/cards", **solution)
        assert not new["ready"] and len(new["cards"]) == 3
        linked = new["cards"][-1]
        assert linked["problemId"] == problem and linked["category"] == "idea"
        assert new["cards"][0]["vote"] == choice
        assert peer.post("/api/cards", json=solution).status_code == 409
        completed = vote(owner, linked["id"], "like")
        assert completed["ready"] and completed["meetingNeeded"] is True
        assert completed["cards"][0]["likes"] == int(choice == "like")
        assert state(peer)["cards"][-1]["problemId"] == problem
        assert (
            peer.post(
                "/api/cards", json={**solution, "problemId": linked["id"]}
            ).status_code
            == 409
        )
        assert not post(owner, "/api/rounds", round=1)["cards"]
        assert peer.post("/api/cards", json=solution).status_code == 404


def test_solution_in_early_results_reopens_unfinished_decks(tmp_path):
    app = create_app(tmp_path / "test.db")
    with local_client(app) as owner, local_client(app) as peer:
        join(peer, create_team(owner)["team"]["code"])
        problem = card(owner, "Нет доступа к стенду")["cards"][0]["id"]
        early = post(owner, "/api/discussion")
        assert early["ready"] and early["meetingNeeded"] is None
        assert early["cards"][0]["likes"] == 0
        new = post(
            peer,
            "/api/cards",
            category="idea",
            text="Выдавать доступ по заявке",
            problemId=problem,
        )
        assert not new["ready"] and not new["team"]["forced"]
        assert [m["remaining"] for m in new["members"]] == [1, 1]
        assert not vote(peer, problem, "dislike")["ready"]
        complete = vote(owner, new["cards"][-1]["id"], "dislike")
        assert complete["ready"] and complete["meetingNeeded"] is False
        assert complete["cards"][-1]["problemId"] == problem
