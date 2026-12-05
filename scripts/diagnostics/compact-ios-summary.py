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
postcondition = 'Checking existence of `"测试目录 · https://example.com/new.xml"' in ui_log
print('Final subscription/folder assertion passed:', details['testResult'] == 'Passed' and postcondition)
if details['testResult'] == 'Failed':
    # Failure messages can contain fixture values, paths and environment details.
    # Never echo them, even when the issue doesn't match any of these categories.
    failures = [f['failureText'] for f in summary.get('testFailures', [])
                if f.get('testIdentifierString') == identifier]
    text = '\n'.join(failures)
    signatures = {
        'background-assertion timeout': r'timed out while acquiring background assertion',
        'automation session setup': r'(?:failed|unable|timed out).*?(?:establish|connect|start|set up).*?automation session',
        'launch completion timeout': r'timed out.*?(?:launch|foreground)|(?:launch|foreground).*?timed out',
        'launch failure': r'(?:failed|unable) to (?:open|launch)\b|launch failed',
        'activation failure': r'(?:failed|unable) to activate\b',
        'launch progress failure': r'(?:failed|unable) to (?:get|receive|obtain) launch progress',
        'process check-in timeout': r'timed out.*?check[ -]?in',
        'automation connection lost': r'(?:lost|interrupted|invalidated).*?connection|connection.*?(?:lost|interrupted|invalidated)',
        'app exited or crashed': r'exited|crashed|no longer running|not running',
        'failed to terminate': r'(?:failed|unable) to terminate',
        'UI query timeout': r'timed out while evaluating UI query',
        'idle or quiescence timeout': r'(?:idle|quiescen).*?timed out|timed out.*?(?:idle|quiescen)',
        'element missing': r'no matches found|failed to find',
        'XCTest assertion': r'XCTAssert\w* failed',
    }
    categories = [key for key, rx in signatures.items() if re.search(rx, text, re.I)]
    print('Target failure signature(s):', ', '.join(categories) or 'unknown')
    # Preserve numeric error codes only for known Apple domain names in this test's issues.
    domains = ('XCTestErrorDomain', 'XCUIAutomationErrorDomain', 'IDETestOperationsObserverErrorDomain',
               'IDELaunchErrorDomain', 'FBSOpenApplicationServiceErrorDomain', 'FBSOpenApplicationErrorDomain',
               'FBProcessExit', 'RBSAssertionErrorDomain', 'RBSRequestErrorDomain', 'NSPOSIXErrorDomain',
               'NSCocoaErrorDomain', 'NSMachErrorDomain', 'IXErrorDomain', 'com.apple.CoreSimulator.SimError',
               'com.apple.dt.XCTest.XCTFuture', 'com.apple.dt.xctest.error', 'com.apple.dt.CoreDeviceError')
    codes = {(m[1], m[2]) for m in re.finditer(
        r'(?<![\w.])(' + '|'.join(map(re.escape, domains)) + r')[\s,;:(]+(?:Code\s*[=:]?\s*)?(-?\d{1,10})\b', text)}
    print('Target issue domain/code:', ', '.join(f'{d}/{c}' for d, c in sorted(codes)) or 'unknown')
    root = json.loads(xc('get object --legacy', '--format', 'json'))
    summaries = root.get('issues', {}).get('testFailureSummaries', {}).get('_values', [])
    types = {f.get('issueType', {}).get('_value') for f in summaries
             if f.get('testCaseName', {}).get('_value') == identifier.replace('/', '.')}
    print('Recorded XCTest issue type:', ', '.join(sorted(types & {
        'Assertion Failure', 'Test Failure', 'Uncaught Exception', 'Uncategorized', 'System Failure'})) or 'unknown')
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
