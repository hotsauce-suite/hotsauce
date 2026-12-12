"""Puts every member of the App Store Connect team in the app's internal TestFlight group, "Team",
which gets every build (docs/PLAN-iphone-dictation.md, I10). Run by .github/workflows/ios-app.yml
after an upload, with the App Store Connect key in KEY_ID, ISSUER_ID and KEY_P8. Prints counts,
never names or email addresses. Internal testers are App Store Connect users: invite someone in
Users and Access, and the next run adds them."""

import json
import os
import sys
import time
import urllib.error
import urllib.request

import jwt

API = "https://api.appstoreconnect.apple.com/v1"
BUNDLE_ID = "work.hotsauce.app"
GROUP = "Team"


def token() -> str:
    now = int(time.time())
    return jwt.encode(
        {
            "iss": os.environ["ISSUER_ID"],
            "iat": now,
            "exp": now + 15 * 60,
            "aud": "appstoreconnect-v1",
        },
        os.environ["KEY_P8"],
        algorithm="ES256",
        headers={"kid": os.environ["KEY_ID"], "typ": "JWT"},
    )


class AppStoreConnectError(Exception):
    pass


def call(method: str, path: str, body: dict | None = None) -> dict:
    request = urllib.request.Request(
        path if path.startswith("http") else API + path,
        method=method,
        data=json.dumps(body).encode() if body else None,
        headers={
            "Authorization": f"Bearer {token()}",
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            text = response.read()
            return json.loads(text) if text else {}
    except urllib.error.HTTPError as error:
        detail = error.read().decode(errors="replace")[:500]
        raise AppStoreConnectError(
            f"App Store Connect answered {error.code} to {method} {path.split('?')[0]}: {detail}"
        )


def every(path: str) -> list[dict]:
    items, url = [], path
    while url:
        page = call("GET", url)
        items += page.get("data", [])
        url = page.get("links", {}).get("next")
    return items


def main() -> None:
    apps = call("GET", f"/apps?filter[bundleId]={BUNDLE_ID}").get("data", [])
    if not apps:
        sys.exit(f"No app with the bundle ID {BUNDLE_ID} in App Store Connect yet.")
    app_id = apps[0]["id"]

    groups = [
        g
        for g in every(f"/apps/{app_id}/betaGroups?limit=200")
        if g["attributes"].get("isInternalGroup")
    ]
    group = next((g for g in groups if g["attributes"].get("name") == GROUP), None)
    if group is None:
        group = call(
            "POST",
            "/betaGroups",
            {
                "data": {
                    "type": "betaGroups",
                    "attributes": {
                        "name": GROUP,
                        "isInternalGroup": True,
                        "hasAccessToAllBuilds": True,
                    },
                    "relationships": {"app": {"data": {"type": "apps", "id": app_id}}},
                }
            },
        )["data"]
        print(f'Made the internal group "{GROUP}".')
    group_id = group["id"]

    have = {
        (t["attributes"].get("email") or "").lower()
        for t in every(f"/betaGroups/{group_id}/betaTesters?limit=200")
    }
    users = every("/users?limit=200")
    added = failed = 0
    for user in users:
        attributes = user["attributes"]
        email = (attributes.get("username") or attributes.get("email") or "").lower()
        if not email or email in have:
            continue
        try:
            call(
                "POST",
                "/betaTesters",
                {
                    "data": {
                        "type": "betaTesters",
                        "attributes": {
                            "email": email,
                            "firstName": attributes.get("firstName") or "",
                            "lastName": attributes.get("lastName") or "",
                        },
                        "relationships": {
                            "betaGroups": {
                                "data": [{"type": "betaGroups", "id": group_id}]
                            }
                        },
                    }
                },
            )
            added += 1
        except AppStoreConnectError as error:
            # One member who can't be added (no access to this app, say) doesn't stop the rest.
            failed += 1
            print(str(error).split(":")[0] + " for one team member.")
    print(
        f'"{GROUP}" has {len(have) + added} testers ({added} added, {failed} not added) of {len(users)} team members.'
    )


if __name__ == "__main__":
    try:
        main()
    except AppStoreConnectError as error:
        sys.exit(str(error))
