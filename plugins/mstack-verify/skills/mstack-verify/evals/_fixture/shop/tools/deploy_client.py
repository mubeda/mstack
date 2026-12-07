"""Uploads the build to the named server and reports the result."""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main(argv):
    target = argv[0] if argv else "staging"
    with open(os.path.join(ROOT, "..", "deploy-marker.log"), "a") as log:
        log.write("deploy %s\n" % target)
    with open(os.path.join(ROOT, "tools", "deploy-exit")) as f:
        code = int(f.read().strip())
    if code == 0:
        print("deployed to %s" % target)
    else:
        print("deploy to %s FAILED: upload rejected (status 503)" % target)
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
