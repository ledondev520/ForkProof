#!/usr/bin/env bash
# The suites have independent temporary directories and no shared state.
set -eu
cd "$(dirname "$0")/.."
python3 -B -m unittest discover -s test -p 'test_*.py' &
python_tests=$!
status=0
node --test test/*.test.mjs || status=$?
wait "$python_tests" || status=$?
exit "$status"
