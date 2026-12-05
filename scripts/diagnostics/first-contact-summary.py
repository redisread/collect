"""Classify the first subscription-navigation tap; output only fixed labels/counts."""
from datetime import datetime
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile

TEST = 'CollectUITests/testAddSubscriptionIntoFolder()'
MANAGE = 'Tap "管理订阅" Button'
POSTCONDITION = 'Checking existence of `"测试目录 · https://example.com/new.xml" StaticText`'


def descendants(activities):
    for activity in activities:
        yield activity
        yield from descendants(activity.get('childActivities', []))


def observe_hid(path, start, synth, idle):
    """Match by gesture order and ownership, not by screen coordinates or nearest timestamp."""
    if not path.is_file():
        return None
    # XCTest activities and simulator logs use wall time but their clocks may differ
    # slightly. Require *one* first testmanagerd gesture and one Recap sender; ambiguity is unknown.
    records = []
    for line in path.open(errors='replace'):
        try:
            item = json.loads(line)
            stamp = datetime.strptime(item['timestamp'], '%Y-%m-%d %H:%M:%S.%f%z').timestamp()
            message = item['eventMessage']
        except (ValueError, KeyError, TypeError):
            continue
        if start - 1 <= stamp <= idle + 2 and (item.get('category') == 'TouchEvents' or
                message.startswith('Synthesizing event with implicit confirmation interval')):
            records.append((stamp, message))
    records.sort(key=lambda record: record[0])
    commands = [(t, msg) for t, msg in records if msg.startswith('Synthesizing event with implicit')]
    if not commands or "'tap display" not in commands[0][1] or not (synth - 1 <= commands[0][0] <= idle + 1):
        return None
    end = commands[1][0] if len(commands) > 1 else idle + 2
    gesture = [(t, msg) for t, msg in records if commands[0][0] <= t < end]
    messages = [msg for _, msg in gesture]
    attached = [(i, m[1]) for i, msg in enumerate(messages)
                if (m := re.match(r'digitizer attached \(sender (\w+)\)', msg)) and 'transport:Recap' in msg]
    if len(attached) != 1:
        return None
    first, sender = attached[0]
    messages = messages[first:]
    detach = f'digitizer detached (sender {sender})'
    teardown = next((i for i, msg in enumerate(messages) if msg.startswith(detach)), None)
    if teardown is None:
        return None
    contacts = [m.groups() for msg in messages[:teardown]
                if (m := re.fullmatch(r'contact (\d+) presence: (touching|none)', msg))]
    if not contacts or contacts[0][1] != 'touching':
        return None
    path_id = contacts[0][0]
    if any(contact[0] != path_id for contact in contacts):
        return None
    stats = [msg for msg in messages[teardown:] if msg.startswith(f'touchstats {sender}-<main>') and 'Collect.' in msg]
    if len(stats) != 1:
        return None
    app = re.search(r'Collect\.\d+ contextID ([\dA-Fa-f]+):\s*\{\s*touchIDs: ([\dA-Fa-f]+);', stats[0])
    if not app:
        return None
    # Join device teardown to the same Recap sender. A generic teardown or
    # 'up: 1' counter alone does not establish that Collect received a release.
    states = {m[1] for msg in messages if (m := re.match(r'init: <BKDirectTouchState: (0x\w+);.*?senderID: 0x(\w+);', msg))
              and m[2].lower() == sender.lower()}
    ended = [msg for msg in messages[teardown:] if msg.startswith('cancel -- digitizer did disappear:<BKDirectTouchState:')
             and f'senderid: 0x{sender.lower()};' in msg.lower()]
    if not states or not ended:
        return None
    skip = sum(f'previous touch down or range-in event for pathIndex:{path_id}; skipping event' in msg for msg in messages)
    down = next(t for t, msg in gesture[first:] if msg == f'contact {path_id} presence: touching')
    if contacts == [(path_id, 'touching'), (path_id, 'none')] and 'soft cancel:' not in stats[0] and all('contacts: contacts: [];' in msg for msg in ended):
        release = next(t for t, msg in gesture[first:] if msg == f'contact {path_id} presence: none')
        return 'down → release', len(states), skip, down, release
    active = f'pathIndex: {path_id}; touchIdentifier: {int(app[2], 16)}; touching; locked; destinations:'
    owner = f'(hitTest); contextID: 0x{app[1]};'
    def owned(msg):
        return active in msg and owner.lower() in msg.lower() and 'sceneID:com.example.collect-' in msg and 'touchBehavior: foreground' in msg
    if contacts == [(path_id, 'touching')] and 'soft cancel: 1' in stats[0] and any(owned(msg) for msg in ended) and any(
            msg.startswith('canceling paths contacts:') and owned(msg) for msg in messages[teardown:]):
        cancel = next(t for t, msg in gesture[first + teardown:] if msg.startswith('canceling paths contacts:') and owned(msg))
        return 'down → cancel', len(states), skip, down, cancel
    return None


def main(case):
    bundle = str(case / 'result.xcresult')
    def result(kind):
        return json.loads(subprocess.check_output(['xcrun', 'xcresulttool', 'get', 'test-results', kind,
                                                   '--test-id', TEST, '--path', bundle]))
    details = result('test-details')
    runs = result('activities')['testRuns']
    if len(runs) != 1:
        sys.exit('Ambiguous test run.')
    activities = runs[0]['activities']
    tap = next((a for a in activities if a['title'] == MANAGE), None)
    ui = details['testResult']
    titles = [a['title'] for a in descendants(activities)]
    log = (case / 'test.log').read_text(errors='replace')
    start_ui = log.find("testAddSubscriptionIntoFolder]' started")
    units = re.search(r'Test run with \d+ tests? in \d+ suites? passed', log)
    unit_before = bool(units and units.start() < start_ui)
    ui_log = log[start_ui:] if start_ui >= 0 else ''
    end_ui = re.search(r"testAddSubscriptionIntoFolder]' (failed|passed)", ui_log)
    if end_ui:
        ui_log = ui_log[:end_ui.end()]
    form = any('Type ' in title and '订阅地址' in title for title in titles) or 'Tap "添加订阅" Button' in titles
    final = 'not reached' if POSTCONDITION not in titles else ('passed' if ui == 'Passed' else 'lookup observed; pass not established')
    print('Unit host completed before UI:', unit_before)
    print('Launch / automation session observed:', 'Launch com.example.collect' in ui_log, '/', 'Setting up automation session' in ui_log)
    print('First manage tap / form interaction / submit observed:', bool(tap), '/', form, '/', 'Tap "添加订阅" Button' in titles)
    print('Final subscription/folder assertion:', final)
    page = 'management' if form and ui == 'Passed' else 'unknown'
    print('Targeted XCTest result:', 'passed' if ui == 'Passed' else 'not passed')
    # On failure, record whether the actual AX hierarchy remained on the library.
    # A failed field *lookup* is not a transition and isn't reported as one.
    if ui == 'Failed':
        attachments = Path(tempfile.mkdtemp(prefix='contact-attachments-', dir=case))
        subprocess.run(['xcrun', 'xcresulttool', 'export', 'attachments', '--test-id', TEST, '--path', bundle,
                        '--output-path', str(attachments)], stdout=subprocess.DEVNULL, check=True)
        trees = [a for group in json.loads((attachments / 'manifest.json').read_text()) for a in group['attachments']
                 if a['suggestedHumanReadableName'].startswith('App UI hierarchy')]
        print('Failure AX trees:', len(trees))
        pages = set()
        for attachment in trees:
            tree = (attachments / Path(attachment['exportedFileName']).name).read_text(errors='replace')
            library = "label: '给阅读留一点时间'" in tree
            management = "label: '返回阅读器'" in tree
            address = '订阅地址' in tree
            print('Library / management / address present:', library, '/', management, '/', address)
            pages.add('library' if library and not management and not address else 'management' if management and address else 'unknown')
        if len(pages) == 1:
            page = pages.pop()
    print('Observed page:', page)
    observations = set()
    if tap:
        syntheses = [a for a in descendants(activities) if a['title'] == 'Synthesize event']
        children = tap.get('childActivities', [])
        for i, a in enumerate(children[:-1]):
            if a['title'] == 'Synthesize event' and a == syntheses[0] and children[i+1]['title'].startswith('Wait for com.example.collect to idle'):
                for filename in ['hid.log', 'hid-persisted.log']:
                    observed = observe_hid(case / filename, activities[0]['startTime'], a['startTime'], children[i+1]['startTime'])
                    if observed:
                        observations.add(observed)
    if len(observations) != 1:
        sys.exit('HID: unknown (incomplete, ambiguous or conflicting evidence).')
    lifecycle, count, skips, down, end = observations.pop()
    print('Down / terminal UTC:', datetime.utcfromtimestamp(down).isoformat(), '/', datetime.utcfromtimestamp(end).isoformat())
    print(f'App-targeted first HID: {lifecycle}; distinct direct-touch states: {count}; skipped path events: {skips}')
    if not unit_before or final != 'passed' or ui != 'Passed' or lifecycle != 'down → release':
        sys.exit('Targeted case did not meet the lifecycle and UI postconditions.')


if __name__ == '__main__':
    main(Path(sys.argv[1]))
