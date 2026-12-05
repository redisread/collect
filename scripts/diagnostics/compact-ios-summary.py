"""Print only allowlisted XCTest milestones, never raw logs, fixtures or attachments."""
import json
from pathlib import Path
import re
import subprocess
import sys

case, mode = Path(sys.argv[1]), sys.argv[2]
log = (case / 'test.log').read_text(errors='replace')
bundle = str(case / 'result.xcresult')
identifier = 'CollectUITests/testAddSubscriptionIntoFolder()'
start = log.find("testAddSubscriptionIntoFolder]' started")
unit = re.search(r'Test run with \d+ tests? in \d+ suites? passed', log)
unit_before = bool(unit and 0 <= unit.start() < start)
print('Unit host completed before UI:', unit_before)
ui_log = log[start:] if start >= 0 else ''
end = re.search(r"testAddSubscriptionIntoFolder]' (failed|passed)", ui_log)
if end:
    ui_log = ui_log[:end.end()]
for label, needle in [
    ('App launch', 'Launch com.example.collect'),
    ('Automation session', 'Setting up automation session'),
    ('Preview marker lookup', 'Waiting 15.0s for "给阅读留一点时间"'),
    ('First navigation', 'Tap "管理订阅" Button'),
    ('Address field lookup', 'Waiting 8.0s for "订阅地址"'),
    ('Address field tap', 'Tap "订阅地址" TextField'),
    ('Submit subscription', 'Tap "添加订阅" Button'),
    ('Folder postcondition lookup', 'Checking existence of `"测试目录 · https://example.com/new.xml"'),
]:
    timestamp = re.search(r't =\s*([\d.]+)s\s+' + re.escape(needle), ui_log)
    print(f'- {label}: {timestamp[1] + " s" if timestamp else "not observed"}')
print('XCTest launch background-assertion timeout:', 'Timed out while acquiring background assertion' in ui_log)


def xc(command, *args):
    return subprocess.check_output(['xcrun', 'xcresulttool', *command.split(), '--path', bundle, *args], text=True)


if not (Path(bundle) / 'Info.plist').is_file():
    sys.exit('No completed xcresult; this is not a valid test observation.')
summary = json.loads(xc('get test-results summary'))
configs = summary['devicesAndConfigurations']
if len(configs) != 1:
    sys.exit('Unexpected number of test destinations.')
device = configs[0]['device']
fingerprint = device['modelName'], device['osVersion'], device['osBuildNumber']
print('Measured model / runtime / build:', *fingerprint)
details = json.loads(xc('get test-results test-details', '--test-id', identifier))
print('Targeted UI result:', details['testResult'], 'in', round(details['durationInSeconds'], 2), 's')
if details['testResult'] == 'Failed':
    output = case / 'ui-attachments'
    xc('export attachments', '--test-id', identifier, '--output-path', str(output))
    manifest = json.loads((output / 'manifest.json').read_text())
    trees = [a for entry in manifest for a in entry['attachments']
             if a['suggestedHumanReadableName'].startswith('App UI hierarchy')]
    print('Failure AX trees:', len(trees))
    for a in trees:
        tree = (output / Path(a['exportedFileName']).name).read_text(errors='replace')
        print('- Library marker:', "label: '给阅读留一点时间'" in tree,
              '; management back button:', "label: '返回阅读器'" in tree,
              '; address field:', '订阅地址' in tree)
if fingerprint != ('iPhone 17 Pro', '26.4.1', '23E254a'):
    sys.exit('Runtime mismatch: exclude this observation.')
if start < 0 or (mode == 'after-unit-host' and not unit_before) or (mode == 'fresh-ui' and unit):
    sys.exit('Selected lifecycle was not observed: exclude this observation.')
if details['testResult'] != 'Passed':
    sys.exit('Targeted test did not pass.')
