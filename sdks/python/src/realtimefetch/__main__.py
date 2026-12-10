"""Command line: `realtimefetch https://example.com` prints the page's markdown."""
import sys

from .client import RealtimeFetch, RealtimeFetchError


def main() -> None:
    if len(sys.argv) != 2 or sys.argv[1] in ("-h", "--help"):
        sys.exit("usage: realtimefetch URL   (set REALTIME_API_KEY first)")
    try:
        print(RealtimeFetch().markdown(sys.argv[1]))
    except RealtimeFetchError as err:
        sys.exit(str(err))


if __name__ == "__main__":
    main()
