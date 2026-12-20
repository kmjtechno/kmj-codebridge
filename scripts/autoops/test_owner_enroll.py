import unittest
from types import SimpleNamespace
from owner_enroll_fixed_dispatch import unit_files_absent


class CollisionTests(unittest.TestCase):
    def test_empty_listing_exit_one_is_not_collision_or_hidden_error(self):
        self.assertTrue(unit_files_absent(SimpleNamespace(returncode=1, stdout='', stderr='')))
        self.assertTrue(unit_files_absent(SimpleNamespace(returncode=0, stdout='', stderr='')))
        for code, out, err in [(0, 'kmj-autoops-request.socket enabled', ''),
                               (1, '', 'Failed to connect to bus'),
                               (2, '', ''),
                               (1, 'kmj-autoops-request@.service disabled', '')]:
            self.assertFalse(unit_files_absent(SimpleNamespace(returncode=code, stdout=out, stderr=err)))
