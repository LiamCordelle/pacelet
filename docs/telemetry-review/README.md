# Settings-only soft launch · Phase 7C

Review the [notice](PRIVACY.md), [store text](../../store-assets/release-notes-0.11.0.txt) and [provider and retention review](notice-review.md). Sharing starts off. The watch skips the invitation. The [phone settings](settings-only-phone.png) and [expanded policy](settings-only-phone-policy.png) show how to opt in, withdraw and contact the developer. The watch screens below belong to the earlier invitation prototype.

## Optional sharing · Phase 5A review

These screens illustrate the proposed wording. The temporary Pacelet Dev build has no sender. The [current policy](../../PRIVACY.md) still applies to ordinary builds.

## After saving

Up chooses Yes. Down or Back declines. Select opens More without changing the choice. The triggering workout stays private.

![Watch invitation](usage-invitation.png)

## More

Down moves through the pages. Up goes back one page. Select or Back returns to the question.

![What we send](usage-shared.png)
![Your privacy](usage-private.png)
![Your choice](usage-choice.png)

## Phone settings

The [proposed policy](PRIVACY.md) opens inside settings without a network request. [View the expanded phone layout](phone-policy.png).

![Phone privacy controls](phone.png)

## Reproduce

Run `python3 tools/preview_consent.py` from the project root with Node 24, the Pebble SDK, the sibling watch renderer, Chrome and the telemetry dependencies installed. Add `--emulator` for the full Emery run. This resets the emulator for synthetic GPS and closes it afterwards. Check that no emulator or pypkjs process remains. The tool uses a disposable project, the Pacelet Dev UUID and empty settings. It discards the package after rendering.
