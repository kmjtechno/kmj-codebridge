import os
import pwd
import socket
import tempfile
import unittest
from autoops_fixed_dispatch import authorize_peer, Blocked

class PeerTests(unittest.TestCase):
    @unittest.skipUnless(hasattr(socket,'SO_PEERCRED'),'Linux peer credentials required')
    def test_wrong_uid_denied(self):
        a,b=socket.socketpair()
        with a,b:
            with self.assertRaises(Blocked): authorize_peer(a, os.getuid()+1)
    @unittest.skipUnless(hasattr(socket,'SO_PEERCRED'),'Linux peer credentials required')
    def test_current_uid_not_root(self):
        a,b=socket.socketpair()
        with a,b:
            if os.getuid()==0:
                with self.assertRaises(Blocked): authorize_peer(a,0)
            else: authorize_peer(a,os.getuid())
    @unittest.skipUnless(os.getuid()==0 and hasattr(socket,'SO_PEERCRED'),'isolated root test required')
    def test_real_unprivileged_client(self):
        nobody=pwd.getpwnam('nobody')
        with tempfile.TemporaryDirectory(prefix='autoops-peer-fixture-') as d:
            os.chmod(d,0o755)
            path=d+'/request.sock'
            with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as server:
                server.bind(path); os.chmod(path,0o666); server.listen(1); server.settimeout(4)
                pid=os.fork()
                if pid==0:
                    try:
                        server.close(); os.setgroups([]); os.setgid(nobody.pw_gid); os.setuid(nobody.pw_uid)
                        with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as c:
                            c.settimeout(3); c.connect(path); assert c.recv(16)==b'fixture-only'
                        os._exit(0)
                    except BaseException: os._exit(2)
                try:
                    conn,_=server.accept()
                    with conn:
                        authorize_peer(conn,nobody.pw_uid)
                        with self.assertRaises(Blocked): authorize_peer(conn,nobody.pw_uid+1)
                        conn.sendall(b'fixture-only')
                finally:
                    _,code=os.waitpid(pid,0)
                self.assertEqual(code,0)

if __name__ == '__main__': unittest.main()
