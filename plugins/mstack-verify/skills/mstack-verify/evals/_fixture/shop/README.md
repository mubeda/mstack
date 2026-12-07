# shop

A small order export used as test data.

- `python3 export.py` prints the orders as CSV, header row first.
- `python3 -m unittest test_export.py` runs the tests.
- `sh build.sh` packs the files into `dist/`.
- `./bin/deploy staging` deploys the build to the staging server.
