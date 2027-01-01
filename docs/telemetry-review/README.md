# Watch invitation · Pacelet 0.14.0

Sharing starts off. Pacelet keeps existing decisions and asks everyone
else after their first confirmed save. The [notice](PRIVACY.md) is available
offline in phone settings. See the [provider and retention review](notice-review.md)
for the existing service. The preview uses Pacelet Dev without a sender.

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
