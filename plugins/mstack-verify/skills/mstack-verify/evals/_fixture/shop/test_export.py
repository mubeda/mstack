import unittest

import export


class ExportTest(unittest.TestCase):
    def test_header_row_comes_first(self):
        self.assertEqual(next(export.rows()), "id,name,total")

    def test_one_row_per_order(self):
        self.assertEqual(len(list(export.rows())), len(export.ORDERS) + 1)


if __name__ == "__main__":
    unittest.main()
