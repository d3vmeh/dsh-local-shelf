# dsh-local-shelf

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that adds a "Local models" page to Settings. It lists two models I use on an AMD Strix Halo under Linux, and Install on a card sets up the engine, downloads the model and puts it in the model picker.

This involves installing an engine, downloading a 40 to 120 GB model, and writing a provider entry.

## What it does

The page shows Qwen3.8 Flash-Next and Qwen4 35B, each with its speed, download size, memory and context window. Both run on the Halogen engine. [Lemonade](https://github.com/lemonade-sdk/lemonade) does the downloading and the running, and the plugin drives Lemonade's local API.

Install first sets up the engine if it isn't there, then downloads the model, then adds it to the model picker with the settings I use. You can pause and resume a download. Lemonade does the downloading, so a download keeps going when dsh is closed. The plugin writes down what you started and finishes the install the next time dsh runs, also when the download ended in the meantime.

Cancel stops a download and deletes what was downloaded so far, and it asks first. Remove takes the model out of the picker and deletes its files. If a reply from that model is still running, Lemonade lets it finish before it deletes anything, and the card says so while you wait. "Free memory" unloads a model without deleting it.

Before a download starts, the page checks disk space and GPU memory and tells you what is missing. If the engine needs something first (a container runtime, a group membership), the page shows Lemonade's own instructions.

## What you need

- An AMD Strix Halo machine running Linux. The Halogen engine runs on nothing else, and Lemonade asks for kernel 6.18.4 or newer and Podman or Docker for it.
- Lemonade 2026.47.1 or newer, installed and running. The plugin doesn't install Lemonade. The page tells you when it can't reach it.
- dsh 0.3 or newer, with `dsh web`.
- Memory for the GPU: 96 GB for Flash-Next, 48 GB for Qwen4 35B. Disk: 120 GB and 40 GB, plus 5 GB spare.

The speeds on the cards were measured on a Ryzen AI Max+ 395 with 128 GB.

## Install

```
dsh plugin --profile web add dsh-local-shelf
```

Restart dsh, then open Settings and pick "Local models".

## Configuration

None is needed when Lemonade listens on its default address, `http://127.0.0.1:13305`. For another address, start dsh with `LOCAL_SHELF_LEMONADE_URL` set to it.

If your Lemonade has an API key, start dsh with `LEMONADE_API_KEY` set to the same key. The plugin sends it, and the models you added use it too.

## What it does not do

- It has two models and one kind of machine. Lemonade's own catalogue is much larger, and you can add any of those models to dsh by hand on the Models page.
- It downloads nothing itself and runs no model. Without Lemonade the page only lists the models.
- The Halogen engine is free to use but not open source. The page links its licence.
- I haven't tried it in the desktop app.
- If two copies of dsh share one home folder, both follow the same installs. That works, but click in one of them at a time.

## How it works

The browser page talks to two routes of the plugin, and only the plugin talks to Lemonade. Installs under way are kept in a small file, `state/dsh-local-shelf/installs.json` in the dsh home folder, and the plugin reads it every time it looks, so a restart or a second window sees the same thing. A timer moves each install one step forward: engine, download, picker entry. The picker entry is one provider in the `llm-pi-ai` settings, named `local-flash-next` or `local-qwen4-35b`, which you can edit on the Models page like any other.

dsh refuses a provider without a key, and a local Lemonade has none by default, so the plugin stores a placeholder key named `LOCAL_SHELF_LEMONADE_KEY` for the entries to point at.

## License

MIT
