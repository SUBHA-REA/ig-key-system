#!/usr/bin/env python3
"""Optional Instagram follower checker using instagrapi.

Supports three ways to authenticate (checked in order):
  1. IG_SESSION_JSON env var (JSON string from cl.dump_settings())
  2. IG_SESSIONID env var (Instagram 'sessionid' cookie string)
  3. sessionFile path passed in stdin payload / IG_SESSION_FILE

Reads JSON from stdin:
  {
    "targetUsername": "devl14oper",
    "followerUsernames": ["acc1", "acc2", "acc3", "acc4", "acc5"],
    "sessionFile": "./verifier/ig_session.json"
  }

Writes JSON to stdout:
  { "results": { "acc1": true, ... } }
or on setup/auth error:
  { "error": "descriptive message" }
"""

import json
import os
import sys
import time


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except Exception as exc:
        print(json.dumps({"error": f"Invalid JSON input: {exc}"}))
        return 0

    target_username = str(payload.get("targetUsername", "")).strip().lstrip("@").lower()
    follower_usernames = [
        str(u).strip().lstrip("@").lower()
        for u in payload.get("followerUsernames", [])
        if str(u).strip()
    ]
    session_file = str(payload.get("sessionFile", "")).strip()

    if not target_username or not follower_usernames:
        print(json.dumps({"error": "targetUsername and followerUsernames are required"}))
        return 0

    try:
        from instagrapi import Client  # type: ignore
    except ImportError:
        print(
            json.dumps(
                {
                    "error": (
                        "Python package 'instagrapi' is not installed. "
                        "Install it with: pip install -r verifier/requirements.txt"
                    )
                }
            )
        )
        return 0

    session_json = os.environ.get("IG_SESSION_JSON", "").strip()
    session_id = os.environ.get("IG_SESSIONID", "").strip()

    try:
        cl = Client()
        cl.delay_range = [1, 2]

        if session_json:
            settings_dict = json.loads(session_json)
            cl.set_settings(settings_dict)
            if not cl.user_id:
                print(json.dumps({"error": "IG_SESSION_JSON is missing an active user_id"}))
                return 0
        elif session_id:
            cl.login_by_sessionid(session_id)
        elif session_file and os.path.exists(session_file):
            cl.load_settings(session_file)
            if not cl.user_id:
                print(json.dumps({"error": "Loaded IG session file has no active user_id"}))
                return 0
        else:
            print(
                json.dumps(
                    {
                        "error": (
                            "Instagram session not configured. Set IG_SESSION_JSON or "
                            "IG_SESSIONID environment variable (or provide IG_SESSION_FILE)."
                        )
                    }
                )
            )
            return 0

        target_id = str(cl.user_id_from_username(target_username))

        results = {}
        for idx, uname in enumerate(follower_usernames):
            if idx > 0:
                time.sleep(0.4)
            matches = cl.search_followers(user_id=target_id, query=uname)
            found = any(
                str(getattr(user, "username", "")).strip().lower() == uname
                for user in matches
            )
            results[uname] = found

        print(json.dumps({"results": results}))
        return 0
    except Exception as exc:
        print(json.dumps({"error": f"instagrapi check failed: {exc}"}))
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
