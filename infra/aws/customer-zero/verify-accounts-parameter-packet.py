#!/usr/bin/env python3
"""Validate a protected Accounts forward/inverse parameter packet.

The packet must reuse the previous CloudFormation template, preserve every
unrelated parameter with UsePreviousValue, and change exactly one parameter
between the forward and inverse inputs. The preimage template digest is
compared with a supplied live template so a stale packet cannot progress.

Only metadata is printed: parameter names, counts and digests. Parameter
values other than the single intended change are never echoed.
"""
import argparse
import hashlib
import json
import sys

STACK_PREFIX = "arn:aws:cloudformation:us-east-2:915087794461:stack/paige-cloud-customer-zero-accounts/"
RECEIVER_PARAMETER = "ProductionGitHubEventVersion"
EXPECTED_FORWARD = "2"
EXPECTED_INVERSE = "1"
PARAMETER_COUNT = 40


class InvalidPacket(Exception):
    pass


def parameters(entry, label):
    values = {}
    for item in entry:
        if not isinstance(item, dict):
            raise InvalidPacket(label + " entry is not an object")
        key = item.get("ParameterKey")
        if not isinstance(key, str) or not key or key in values:
            raise InvalidPacket(label + " has a missing or duplicate key")
        if item.get("UsePreviousValue") is True:
            if set(item) != {"ParameterKey", "UsePreviousValue"}:
                raise InvalidPacket(label + " mixes UsePreviousValue with a value")
            values[key] = None
        elif "ParameterValue" in item:
            if set(item) != {"ParameterKey", "ParameterValue"}:
                raise InvalidPacket(label + " mixes a value with other fields")
            values[key] = item["ParameterValue"]
        else:
            raise InvalidPacket(label + " entry has neither a value nor UsePreviousValue")
    return values


def normalized_digest(template):
    return hashlib.sha256(json.dumps(template, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def change_descriptor(forward, inverse):
    literals = {key: value for key, value in forward.items() if value is not None}
    descriptor = {"forward": {RECEIVER_PARAMETER: EXPECTED_FORWARD},
                  "inverse": {RECEIVER_PARAMETER: EXPECTED_INVERSE},
                  "preserved": sum(1 for value in forward.values() if value is None)}
    return descriptor


def check(packet, template=None):
    try:
        forward_input = packet["forward"]["input"]
        inverse_input = packet["inverse"]["input"]
    except (KeyError, TypeError):
        raise InvalidPacket("packet lacks forward/inverse inputs")
    for label, entry in (("forward", forward_input), ("inverse", inverse_input)):
        if entry.get("UsePreviousTemplate") is not True:
            raise InvalidPacket(label + " does not reuse the previous template")
        if entry.get("ChangeSetType") != "UPDATE":
            raise InvalidPacket(label + " is not an UPDATE change set")
        if not str(entry.get("StackName", "")).startswith(STACK_PREFIX):
            raise InvalidPacket(label + " targets another stack")
    if forward_input["StackName"] != inverse_input["StackName"]:
        raise InvalidPacket("forward and inverse target different stacks")

    forward = parameters(forward_input.get("Parameters"), "forward")
    inverse = parameters(inverse_input.get("Parameters"), "inverse")
    for label, values in (("forward", forward), ("inverse", inverse)):
        if len(values) != PARAMETER_COUNT:
            raise InvalidPacket(label + " does not carry exactly " + str(PARAMETER_COUNT) + " parameters")
    if set(forward) != set(inverse):
        raise InvalidPacket("forward and inverse parameter sets differ")

    forward_literals = {key for key, value in forward.items() if value is not None}
    inverse_literals = {key for key, value in inverse.items() if value is not None}
    if forward_literals != {RECEIVER_PARAMETER} or inverse_literals != {RECEIVER_PARAMETER}:
        raise InvalidPacket("exactly " + RECEIVER_PARAMETER + " must be a literal change")
    if forward[RECEIVER_PARAMETER] != EXPECTED_FORWARD or inverse[RECEIVER_PARAMETER] != EXPECTED_INVERSE:
        raise InvalidPacket("the receiver version change is not 1 to 2")

    if template is not None:
        recorded = packet.get("preimage", {}).get("normalizedDecodedTemplateSha256")
        actual = normalized_digest(template)
        if recorded != actual:
            raise InvalidPacket("the packet preimage template digest is stale")

    return change_descriptor(forward, inverse)


def self_test(packet, template):
    check(packet, template)
    mutations = []

    def mutate(name, change):
        copy = json.loads(json.dumps(packet))
        change(copy)
        try:
            check(copy, template)
        except InvalidPacket:
            mutations.append(name)
        else:
            raise SystemExit("self-test failed to reject " + name)

    mutate("second literal", lambda p: p["forward"]["input"]["Parameters"].append(
        {"ParameterKey": "SiteOrigin", "ParameterValue": "https://example.test"}))
    mutate("dropped preservation", lambda p: p["forward"]["input"]["Parameters"].pop())
    mutate("inverse points to forward value", lambda p: p["inverse"]["input"]["Parameters"].__setitem__(
        next(i for i, e in enumerate(p["inverse"]["input"]["Parameters"])
             if e.get("ParameterKey") == RECEIVER_PARAMETER),
        {"ParameterKey": RECEIVER_PARAMETER, "ParameterValue": EXPECTED_FORWARD}))
    mutate("stale preimage", lambda p: p["preimage"].__setitem__("normalizedDecodedTemplateSha256", "0" * 64))
    return mutations


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--packet", required=True)
    parser.add_argument("--live-template", help="CloudFormation get-template JSON response")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    packet = json.load(open(args.packet, encoding="utf-8"))
    template = None
    if args.live_template:
        response = json.load(open(args.live_template, encoding="utf-8"))
        body = response.get("TemplateBody", response)
        template = json.loads(body) if isinstance(body, str) else body
    descriptor = check(packet, template)
    result = {"result": "PASS", "stack": packet["forward"]["input"]["StackName"],
              "parameters": PARAMETER_COUNT, "preserved": descriptor["preserved"],
              "forward_change": descriptor["forward"], "inverse_change": descriptor["inverse"],
              "preimage_checked": template is not None}
    if args.self_test and template is not None:
        result["rejected_mutations"] = self_test(packet, template)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    try:
        main()
    except InvalidPacket as error:
        print(json.dumps({"result": "FAIL", "reason": str(error)}))
        sys.exit(1)
