import unittest
from autoops_fixed_dispatch import *

class Tests(unittest.TestCase):
    def setUp(self):
        common = {'LoadState':'loaded','DropInPaths':'','NeedDaemonReload':'no','ActiveState':'active'}
        self.t = {**common, 'FragmentPath':str(UNITS/TIMER),'UnitFileState':'enabled','Triggers':SERVICE}
        self.s = {**common,'FragmentPath':str(UNITS/SERVICE),'ActiveState':'inactive','User':'root','Result':'success','ExecMainCode':'1','ExecMainStatus':'0','ExecMainStartTimestampMonotonic':'100','ExecMainExitTimestampMonotonic':'200'}
        self.calls = []
    def read(self, unit, fields): return dict(self.t if unit == TIMER else self.s)
    def pin(self): pass
    def invoke(self, args, timeout):
        self.calls.append(args)
        self.s.update(ExecMainStartTimestampMonotonic='100000001',ExecMainExitTimestampMonotonic='100000002')
    def run_job(self): return dispatch(self.read,self.pin,self.invoke,lambda:200000000)
    def test_success(self):
        r=self.run_job(); self.assertEqual(self.calls,[['start',SERVICE]]); self.assertTrue(r['lastRunSucceeded']); self.assertFalse(r['triggerProven']); self.assertFalse(r['arbitraryRootAuthorized'])
    def test_disabled(self):
        self.t['UnitFileState']='disabled'; self.assertRaisesRegex(Blocked,'OWNER_TIMER_NOT_ENABLED',self.run_job); self.assertEqual(self.calls,[])
    def test_dropin(self):
        self.s['DropInPaths']='/bad'; self.assertRaisesRegex(Blocked,'UNIT_IDENTITY_UNVERIFIED',self.run_job); self.assertEqual(self.calls,[])
    def test_busy(self):
        self.s['ActiveState']='activating'; self.assertRaisesRegex(Blocked,'UNIT_NOT_IDLE',self.run_job); self.assertEqual(self.calls,[])
    def test_previous_failure(self):
        self.s['Result']='exit-code'; self.assertRaisesRegex(Blocked,'PREVIOUS_FAILURE_OWNER_REVIEW',self.run_job); self.assertEqual(self.calls,[])
    def test_pin_mismatch(self):
        def bad(): raise Blocked('PIN_MISMATCH')
        self.pin=bad; self.assertRaisesRegex(Blocked,'PIN_MISMATCH',self.run_job); self.assertEqual(self.calls,[])
    def test_rate_limit(self):
        self.s['ExecMainStartTimestampMonotonic']='199999999'; self.assertRaisesRegex(Blocked,'RECENT_RUN_RATE_LIMIT',self.run_job); self.assertEqual(self.calls,[])
    def test_failed_readback(self):
        def bad(args,timeout): self.calls.append(args); self.s['Result']='exit-code'
        self.invoke=bad; self.assertRaisesRegex(Blocked,'COMPLETION_NOT_VERIFIED',self.run_job)
    def test_no_new_invocation(self):
        self.invoke=lambda args,timeout:None; self.assertRaisesRegex(Blocked,'COMPLETION_NOT_VERIFIED',self.run_job)
    def test_parse(self):
        self.assertEqual(parse('A=x\nB=\n',('A','B')),{'A':'x','B':''})
        for raw in ('A=x\nA=y\n','A=x\n','A=x\nB=y\nC=z\n'):
            self.assertRaises(Blocked,parse,raw,('A','B'))

if __name__=='__main__': unittest.main()
