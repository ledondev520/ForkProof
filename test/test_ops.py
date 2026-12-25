"""Pure local tests. Never invoke a provider CLI, an installer or a running VM."""
import datetime as dt
import pathlib
import shlex
import subprocess
import tempfile
import tomllib
import unittest
from decimal import Decimal

from ops import budget
from ops.configure import configure
from ops.privacy import scan


class OfflineTests(unittest.TestCase):
    def test_cloud_script_defaults_to_plan(self):
        script = 'ops/gcp_session.sh'
        before = dt.datetime.now(dt.timezone.utc)
        out = subprocess.check_output(['bash', script], text=True)
        after = dt.datetime.now(dt.timezone.utc)
        args = out.splitlines()
        self.assertIn('OFFLINE PLAN', args[0])
        for f in ['--zone=us-central1-a', '--machine-type=n2-standard-4', '--enable-nested-virtualization',
                  '--image=ubuntu-2604-resolute-amd64-v20261222', '--instance-termination-action=DELETE',
                  '--boot-disk-auto-delete', '--no-service-account', '--provisioning-model=STANDARD']:
            self.assertIn(f, args)
        self.assertIn('--boot-disk-size=20GB', args)
        self.assertIn('--boot-disk-type=pd-balanced', args)
        self.assertIn('--no-restart-on-failure', args)
        self.assertIn('--create-disk=name=fpn2-preview-data,device-name=forkproof-data,'
                      'size=100GB,type=pd-balanced,auto-delete=yes', args)
        self.assertNotIn('--max-run-duration', out)
        value = next(l.partition('=')[2] for l in args if l.startswith('--termination-time='))
        cutoff = dt.datetime.fromisoformat(value.replace('Z','+00:00'))
        self.assertGreaterEqual((cutoff-before).total_seconds(),7199)
        self.assertLessEqual((cutoff-after).total_seconds(),7200)

    def test_reservations(self):
        self.assertEqual(budget.estimated(0,730,0).quantize(Decimal('0.01')), Decimal('12.00'))
        self.assertLess(budget.estimated(6,8,2**28),Decimal('1.385'))
        self.assertLess(budget.estimated(2,4,85*2**20),Decimal('0.60'))
        for used in range(3):
            budget.eligible(used,Decimal(2),Decimal('0.2'))
        for used,credit,over in [(3,'2','0'),(0,'1.99','0'),(2,'2','0.21'),(0,'2','-1'),(0,'NaN','0')]:
            with self.assertRaises(ValueError):
                budget.eligible(used,Decimal(credit),Decimal(over))

    def test_inventory_requires_all_four_zero(self):
        name = 'sample'
        rows = [[{'name':name,'networkInterfaces':[{'accessConfigs':[{'natIP':'sample-ip'}]}]}],
                [{'name':name+'-data'}], [{'name':'other','address':'sample-ip'}],
                [{'status':'RUNNING','targetLink':'/instances/sample'}]]
        self.assertEqual(budget.inventory(rows,name,'sample-ip'),[1,1,2,1])
        self.assertEqual(budget.inventory([[],[],[],[]],name,''),[0,0,0,0])
        with self.assertRaises(ValueError):
            budget.inventory([[],None,[],[]],name,'')

    def test_vm_contract_rejects_orphans(self):
        # Synthetic config object only. Not a provider response or an execution log.
        cutoff = budget.deadline(0)
        vm = dict(name='sample',labels={'forkproof':'sample'},zone='/us-central1-a',machineType='/n2-standard-4',
                  advancedMachineFeatures={'enableNestedVirtualization':True},
                  scheduling=dict(instanceTerminationAction='DELETE',automaticRestart=False,
                                  provisioningModel='STANDARD',onHostMaintenance='TERMINATE',terminationTime=cutoff),
                  networkInterfaces=[dict(accessConfigs=[dict(natIP='example')])],
                  disks=[dict(source='/sample',diskSizeGb='20',boot=True,autoDelete=True),
                         dict(source='/sample-data',diskSizeGb='100',boot=False,autoDelete=True)])
        self.assertEqual(budget.verify(vm,'sample',cutoff),'example')
        with self.assertRaises(ValueError):
            budget.verify(vm,'sample',budget.deadline(1))
        vm['disks'][1]['diskSizeGb'] = '80'
        with self.assertRaises(ValueError):
            budget.verify(vm,'sample',cutoff)
        vm['disks'][1]['diskSizeGb'] = '100'
        vm['disks'][1]['autoDelete'] = False
        with self.assertRaises(ValueError):
            budget.verify(vm,'sample',cutoff)

    def test_writeback_space_with_fully_allocated_pool(self):
        src = pathlib.Path('ops/host.sh').read_text()
        self.assertIn('$((100*1024*1024*1024))', src)
        self.assertIn('mkfs.ext4 -q -m 1 "$disk"', src)
        self.assertIn('96*1024*1024*1024', src)
        self.assertIn('df -h /mnt/virtax-data', src)
        self.assertIn('25*1024*1024*1024', src)
        self.assertGreater(96*1024 - 64*1024, 20480)

    def test_storage_readback_without_directory_listing(self):
        # The installer makes the directory root-only. Test path resolution
        # with a searchable directory that cannot be listed by this user.
        src = pathlib.Path('ops/host.sh').read_text()
        with tempfile.TemporaryDirectory() as tmp:
            folder = pathlib.Path(tmp) / 'virtax'
            folder.mkdir()
            values = ['local = "/mnt/virtax-data/worker-storage"',
                      'file = "/mnt/virtax-data/pool.img"']
            (folder / 'storage.toml').write_text('other = "ignore"\n' + '\n'.join(values) + '\n')
            folder.chmod(0o111)
            try:
                command = next(line.strip() for line in src.splitlines()
                               if line.strip().startswith('grep ') and '/etc/virtax/storage.toml' in line)
                args = shlex.split(command.removesuffix('||'))
                self.assertEqual(args[-1], '/etc/virtax/storage.toml')
                actual = subprocess.check_output([*args[:-1], folder / 'storage.toml'], text=True)
                self.assertEqual(actual.splitlines(), values)
            finally:
                folder.chmod(0o700)

    def test_host_reads_signature_types_before_formatting(self):
        # Exercise the two production lines only. No device or formatter is used.
        src = pathlib.Path('ops/host.sh').read_text()
        start = src.index('signatures=$(wipefs')
        probe = src[start:src.index('    mount=', start)]
        self.assertLess(start, src.index('mkfs.ext4'))
        command = probe.split('$(', 1)[1].partition(')')[0]
        self.assertEqual(shlex.split(command),
                         ['wipefs', '--no-act', '--noheadings', '--output', 'TYPE', '$disk'])
        for output, code, expected in [('', 0, 0), ('ext4', 0, 1), ('', 2, 2)]:
            with self.subTest(output=output, code=code):
                res = subprocess.run(['bash', '-ec', """
disk='synthetic blank'
wipefs() {
  [[ $# = 5 && "$5" = "$disk" ]] || return 77
  printf '%s' "$result"
  return "$rc"
}
""" + probe], env={'result': output, 'rc': str(code)})
                self.assertEqual(res.returncode, expected)

    def test_installer_template_rewrite(self):
        src = """
[release]
version = "latest"
[cluster]
ssh = "old"
at = "old"
[[cluster.ranges]]
blocks = []
[[cluster.ranges]]
blocks = []
[cluster.worker]
outside = "old"
[[control]]
[[worker]]
[worker.storage.pools.local]
file = "old"
size = "old"
[[ingress]]
addresses = []
"""
        result = configure(src,'example','ens4','192.0.2.1')
        self.assertIn('api_listen = "127.0.0.1:7400"', result)
        storage = tomllib.loads(result)['worker'][0]['storage']
        self.assertEqual(storage['local'], '/mnt/virtax-data/worker-storage')
        self.assertEqual(storage['pools']['local']['file'], '/mnt/virtax-data/pool.img')
        self.assertEqual(result.count('192.0.2.1/32'),2)
        for val in ('/mnt/virtax-data/pool.img','64GiB','0.1.20','ens4'):
            self.assertIn(val,result)
        with self.assertRaises(ValueError):
            configure(src.replace('blocks = []',''),'example','ens4','192.0.2.1')

    def test_scan_detects_private_material(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp)/'sample'
            path.write_text('unit'+'@'+'invalid.test'+'\n'+'--project='+'example-only')
            self.assertEqual(len(list(scan(path))),2)

    def test_synthetic_nonce_does_not_hide_cloud_numbers(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp)/'report.json'
            sample = 'a'*8 + '-aaaa-4aaa-8aaa-' + '0'*12
            path.write_text('"nonce": "'+sample+'"\n"other": "'+'0'*12+'"')
            self.assertEqual(list(scan(path)),[(path,2,'cloud identifiers')])

    def test_every_shell_script_parses(self):
        for folder in ('guest','ops'):
            for script in pathlib.Path(folder).glob('*.sh'):
                subprocess.run(['bash','-n',script],check=True)
