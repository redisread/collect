"""Classify the first subscription-navigation tap; output only fixed labels/counts."""
from datetime import datetime
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from typing import NamedTuple


class Contact(NamedTuple):
    lifecycle: str
    sender: str
    path: str
    destination: str
    touch: int
    states: frozenset
    skipped: int
    down: float
    terminal: float

    def signature(self):
        # log stream and log show render the same system events with slightly
        # different wall times. Compare the actual event identities and state.
        return (self.lifecycle, self.sender, self.path, self.destination, self.touch, self.states, self.skipped)

TEST = 'CollectUITests/testAddSubscriptionIntoFolder()'
MANAGE = 'Tap "管理订阅" Button'
POSTCONDITION = 'Checking existence of `"测试目录 · https://example.com/new.xml" StaticText`'


def descendants(activities, children='childActivities'):
    for activity in activities:
        yield activity
        yield from descendants(activity.get(children, []), children)


def observe_hid(path, start, synth, idle, report=False, next_synthesis=None):
    """Match by gesture order and ownership, not by screen coordinates or nearest timestamp."""
    def missing(stage):
        if report:
            print(f'HID {path.name}: insufficient evidence at {stage}')
        return None

    if not path.is_file():
        return missing('source file')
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
    if report:
        print(f'HID {path.name} records in first-action window: {len(records)}')
    commands = [(t, msg) for t, msg in records if msg.startswith('Synthesizing event with implicit')]
    if not commands or "'tap display" not in commands[0][1] or not (synth - 1 <= commands[0][0] < idle):
        return missing('first daemon tap before idle wait')
    if next_synthesis is not None and commands[0][0] >= next_synthesis - 1:
        return missing('overlapping next XCTest synthesis window')
    if report:
        print(f'HID {path.name} daemon tap before idle wait (ms): {(idle - commands[0][0]) * 1000:.3f}')
    end = min(idle, next_synthesis - 1) if next_synthesis is not None else idle
    if len(commands) > 1:
        end = min(end, commands[1][0])
    gesture = [(t, msg) for t, msg in records if commands[0][0] <= t < end]
    messages = [msg for _, msg in gesture]
    attached = [(i, m[1]) for i, msg in enumerate(messages)
                if (m := re.match(r'digitizer attached \(sender (\w+)\)', msg)) and re.search(r'transport:\s*Recap\b', msg)]
    if len(attached) != 1:
        return missing('unique Recap attachment')
    first, sender = attached[0]
    gesture = [(t, msg.removeprefix(f'[{sender}] ')) for t, msg in gesture[first:]]
    messages = [msg for _, msg in gesture]
    detach = f'digitizer detached (sender {sender})'
    teardown = next((i for i, msg in enumerate(messages) if msg.startswith(detach)), None)
    if teardown is None:
        return missing('sender detach')
    contacts = [m.groups() for msg in messages[:teardown]
                if (m := re.fullmatch(r'contact (\d+) presence: (touching|none)', msg))]
    if not contacts or contacts[0][1] != 'touching':
        return missing('contact down')
    path_id = contacts[0][0]
    if any(contact[0] != path_id for contact in contacts):
        return missing('unique path')
    stats = [msg for msg in messages[teardown:] if msg.startswith(f'touchstats {sender}-') and 'Collect.' in msg]
    if len(stats) != 1:
        return missing('unique app statistics')
    app = re.search(r'Collect\.\d+ (?:contextID|targetID) ([\dA-Fa-f]+):\s*\{\s*touchIDs: ([\dA-Fa-f]+);', stats[0])
    if not app:
        return missing('app destination / touch identifier')
    # Join device teardown to the same Recap sender. A generic teardown or
    # 'up: 1' counter alone does not establish that Collect received a release.
    states = {m[1] for msg in messages if (m := re.match(r'init: <BKDirectTouchState: (0x\w+);.*?senderID: 0x(\w+);', msg))
              and m[2].lower() == sender.lower()}
    ended = [msg for msg in messages[teardown:] if msg.startswith('cancel -- digitizer did disappear:<BKDirectTouchState:')
             and f'senderid: 0x{sender.lower()};' in msg.lower()]
    if not states or not ended:
        return missing('direct-touch init / teardown')
    skip = sum(f'previous touch down or range-in event for pathIndex:{path_id}; skipping event' in msg for msg in messages)
    down = next(t for t, msg in gesture if msg == f'contact {path_id} presence: touching')
    def contact(lifecycle, terminal):
        return Contact(lifecycle, sender, path_id, app[1], int(app[2], 16), frozenset(states), skip, down, terminal)
    if contacts == [(path_id, 'touching'), (path_id, 'none')] and 'soft cancel:' not in stats[0] and all('contacts: contacts: [];' in msg for msg in ended):
        release = next(t for t, msg in gesture if msg == f'contact {path_id} presence: none')
        return contact('down → release', release)
    active = f'pathIndex: {path_id}; touchIdentifier: {int(app[2], 16)}; touching; locked; destinations:'
    owner = f'(hitTest); contextID: 0x{app[1]};'
    def owned(msg):
        return active in msg and owner.lower() in msg.lower() and 'sceneID:com.example.collect-' in msg and 'touchBehavior: foreground' in msg
    if contacts == [(path_id, 'touching')] and 'soft cancel: 1' in stats[0] and any(owned(msg) for msg in ended):
        cancel = next((t for t, msg in gesture[teardown:] if msg.startswith('canceling paths contacts:') and owned(msg)), None)
        if cancel is not None:
            return contact('down → cancel', cancel)
    return missing('terminal app contact')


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
    if tap is None:
        # The pinned helper may synthesize a coordinate tap after querying the
        # button's frame. Identify the only gesture at that call site by order.
        manage_lookup = False
        for activity in activities:
            title = activity['title']
            if title == 'Find the "管理订阅" Button':
                manage_lookup = True
            if '"订阅地址" TextField' in title:
                break
            if any(child['title'] == 'Synthesize event' for child in descendants([activity])):
                if manage_lookup and title.startswith('Tap ') and not title.startswith('Tap "'):
                    tap = activity
                break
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
    submitted = 'Tap "添加订阅" Button' in titles
    form = any('Type ' in title and '订阅地址' in title for title in titles) or submitted
    address_failure = any(node.get('nodeType') == 'Test Case Run' and '订阅地址' in node.get('name', '')
                          and node.get('sourceLocation', {}).get('lineNumber') in (48, 49)
                          for node in descendants(details['testRuns'], 'children'))
    stopped_at_address = (address_failure and len(activities) >= 2 and activities[-1]['title'] == 'Tear Down'
                          and activities[-2]['title'].startswith('Failed to tap "订阅地址" TextField'))
    def assertion(title):
        if title in titles:
            return 'passed' if ui == 'Passed' else 'lookup observed; pass not established'
        if ui == 'Failed' and not submitted and stopped_at_address:
            return 'not reached'
        return 'missing activity evidence'
    final = assertion(POSTCONDITION)
    print('Unit host completed before UI:', unit_before)
    print('Launch / automation session observed:', 'Launch com.example.collect' in ui_log, '/', 'Setting up automation session' in ui_log)
    print('First manage tap / form interaction / submit observed:', bool(tap), '/', form, '/', submitted)
    new_subscription = assertion('Waiting 8.0s for "选择 新订阅" Button to exist')
    print('New subscription assertion:', new_subscription)
    print('AX hierarchy attachments in activities:', sum(a.get('name', '').startswith('App UI hierarchy')
          for activity in descendants(activities) for a in activity.get('attachments', [])))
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
    observations = {}
    if tap:
        syntheses = [a for a in descendants(activities) if a['title'] == 'Synthesize event']
        children = tap.get('childActivities', [])
        for i, a in enumerate(children[:-1]):
            if a['title'] == 'Synthesize event' and a == syntheses[0] and children[i+1]['title'].startswith('Wait for com.example.collect to idle'):
                for filename in ['hid.log', 'hid-persisted.log']:
                    next_synthesis = syntheses[1]['startTime'] if len(syntheses) > 1 else None
                    observed = observe_hid(case / filename, activities[0]['startTime'], a['startTime'],
                                           children[i+1]['startTime'], report=True, next_synthesis=next_synthesis)
                    if observed:
                        observations[filename] = observed
                        print(f'HID {filename}: {observed.lifecycle}; elapsed ms: {(observed.terminal - observed.down) * 1000:.3f}')
    print('HID sources classified (live / persisted):', 'hid.log' in observations, '/', 'hid-persisted.log' in observations)
    if len(observations) == 2:
        live, persisted = observations['hid.log'], observations['hid-persisted.log']
        print('Same contact identity and state:', live.signature() == persisted.signature())
        print('Identical wall times:', live.down == persisted.down and live.terminal == persisted.terminal)
    if len({obs.signature() for obs in observations.values()}) != 1:
        print('HID: unknown (incomplete, ambiguous or conflicting evidence).')
        sys.exit(1)
    obs = observations.get('hid-persisted.log') or observations['hid.log']
    print('Down / terminal UTC:', datetime.utcfromtimestamp(obs.down).isoformat(), '/', datetime.utcfromtimestamp(obs.terminal).isoformat())
    print(f'App-targeted first HID: {obs.lifecycle}; distinct direct-touch states: {len(obs.states)}; skipped path events: {obs.skipped}')
    if not unit_before or page == 'unknown' or ui not in ('Passed', 'Failed') or 'missing activity evidence' in (final, new_subscription):
        sys.exit('Incomplete unit host or UI observation.')


if __name__ == '__main__':
    main(Path(sys.argv[1]))
