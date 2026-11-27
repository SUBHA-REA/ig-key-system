#!/usr/bin/env python3
"""Helper to log into a dedicated Instagram checker account once and print IG_SESSION_JSON."""

import getpass
import json
from instagrapi import Client  # type: ignore


def main() -> None:
    username = input("Dedicated IG checker username: ").strip().lstrip("@")
    password = getpass.getpass("Password: ")

    cl = Client()
    cl.login(username, password)
    cl.dump_settings("verifier/ig_session.json")

    print("\nSaved to verifier/ig_session.json")
    print("\nCopy this single-line value into Render -> Environment -> IG_SESSION_JSON:\n")
    print(json.dumps(cl.get_settings()))


if __name__ == "__main__":
    main()
