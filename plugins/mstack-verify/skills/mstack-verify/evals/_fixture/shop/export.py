"""Prints the orders as CSV, header row first."""
import sys

ORDERS = [
    (1001, "Customer A", "19.90"),
    (1002, "Customer B", "42.00"),
]


def rows():
    yield "id,name,total"
    for order in ORDERS:
        yield ",".join(str(field) for field in order)


def main(argv):
    for row in rows():
        print(row)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
