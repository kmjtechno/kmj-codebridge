import unittest
from autoops_fixed_client import validate_receipt

class ClientTests(unittest.TestCase):
    def test_success(self):
        value=validate_receipt(b'{"status":"FIXED_JOB_COMPLETED","lastRunSucceeded":true,"triggerProven":false,"arbitraryRootAuthorized":false}\n')
        self.assertTrue(value['lastRunSucceeded']); self.assertFalse(value['triggerProven'])
    def test_no_false_grant(self):
        for raw in [b'{"status":"FIXED_JOB_COMPLETED","lastRunSucceeded":true}\n',b'{"status":"FIXED_JOB_COMPLETED","lastRunSucceeded":true,"triggerProven":false,"arbitraryRootAuthorized":true}\n',b'{"status":"FIXED_JOB_COMPLETED","lastRunSucceeded":1,"triggerProven":false,"arbitraryRootAuthorized":false}\n']:
            self.assertRaises(ValueError,validate_receipt,raw)
    def test_duplicate_and_truncation(self):
        for raw in [b'{"status":"BLOCKED","status":"FIXED_JOB_COMPLETED"}\n',b'{}',b'{}\n{}\n',b' '*4097+b'\n']:
            self.assertRaises(ValueError,validate_receipt,raw)
    def test_untrusted_reason(self):
        self.assertEqual(validate_receipt(b'{"status":"BLOCKED","lastRunSucceeded":false,"reason":"untrusted data"}\n')['reason'],'HOST_OPERATION_UNVERIFIED')
    def test_rate_limit_reason(self):
        self.assertEqual(validate_receipt(b'{"status":"BLOCKED","lastRunSucceeded":false,"reason":"RECENT_RUN_RATE_LIMIT"}\n')['reason'],'RECENT_RUN_RATE_LIMIT')

if __name__ == '__main__': unittest.main()
