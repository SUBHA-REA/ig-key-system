#!/usr/bin/env python3
"""Optional Instagram follower checker using instagrapi.

Reads JSON from stdin:
  {
    "targetUsername": "your_account",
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

    if not session_file or not os.path.exists(session_file):
        print(
            json.dumps(
                {
                    "error": (
                        f"Instagram session file not found at '{session_file}'. "
                        "Generate a session file first (see README.md)."
                    )
                }
            )
        )
        return 0

    try:
        cl = Client()
        cl.load_settings(session_file)

        # Verify session is valid
        logged_in_uid = cl.user_id
        if not logged_in_uid:
            print(json.dumps({"error": "Loaded IG session has no active user_id"}))
            return 0

        target_id = cl.user_id_from_username(target_username)

        # Fetch followers of target account (returns dict[user_id_str, UserShort])
        followers = cl.user_followers(target_id, amount=0)
        follower_set = {
            str(user.username).strip().lower()
            for user in followers.values()
            if getattr(user, "username", None)
        }

        results = {uname: (uname in follower_set) for uname in follower_usernames}
        print(json.dumps({"results": results}))
        return 0
    except Exception as exc:
        print(json.dumps({"error": f"instagrapi check failed: {exc}"}))
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
