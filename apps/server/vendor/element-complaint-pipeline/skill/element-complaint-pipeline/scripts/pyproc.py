#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""UTF-8-safe child-process helpers for the pipeline scripts.

Parent scripts decode child stdout/stderr as UTF-8 (errors='replace' keeps
diagnostics readable). Python children get PYTHONUTF8/PYTHONIOENCODING so
JSON with Chinese text is emitted as UTF-8 even when the Windows console or
pipe code page is cp936.
"""
import json
import os
import subprocess
import sys


def utf8_env(extra=None):
    env = dict(os.environ)
    env['PYTHONUTF8'] = '1'
    env['PYTHONIOENCODING'] = 'utf-8'
    if extra:
        env.update({str(k): str(v) for k, v in extra.items()})
    return env


def run_cmd(argv, *, cwd=None, timeout=None, env=None):
    use_env = utf8_env() if env is None else env
    return subprocess.run([str(a) for a in argv], capture_output=True, text=True,
                          encoding='utf-8', errors='replace', env=use_env,
                          cwd=cwd, timeout=timeout)


def run_py(args, *, cwd=None, timeout=None, env=None, utf8_mode=True):
    argv = [sys.executable]
    if utf8_mode:
        argv += ['-X', 'utf8']
    argv += [str(a) for a in args]
    return run_cmd(argv, cwd=cwd, timeout=timeout, env=env)


def tail(text, n=1200):
    return (text or '')[-n:]


def parse_json(text):
    """Return (obj, error). Never raises on malformed or empty output."""
    try:
        return json.loads(text or ''), None
    except Exception as exc:
        return None, str(exc)
