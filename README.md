# dsh-local-shelf

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that adds a "Local models" page, which you open from the left sidebar. It lists two models I use on an AMD Strix Halo under Linux, and Install on a card sets up the engine, downloads the model and puts it in the model picker. You can also add other models from Hugging Face, from a list of popular ones or by pasting a link.

This involves installing an engine, downloading a 40 to 120 GB model, and writing a provider entry.

## What it does

The page shows Qwen3.8 Flash-Next and Qwen4 35B, the two I tested, each with its speed, download size, memory and context window. Both run on the Halogen engine. [Lemonade](https://github.com/lemonade-sdk/lemonade) does the downloading and the running, and the plugin drives Lemonade's local API.

Install first sets up the engine if it isn't there, then downloads the model, then adds it to the model picker with the settings I use. You can pause and resume a download. Lemonade does the downloading, so a download keeps going when dsh is closed. The plugin writes down what you started and finishes the install the next time dsh runs, also when the download ended in the meantime.

Cancel stops a download and deletes what was downloaded so far, and it asks first. Remove takes the model out of the picker and deletes its files. If a reply from that model is still running, Lemonade lets it finish before it deletes anything, and the card says so while you wait. "Free memory" unloads a model without deleting it.

### Adding other models

"Add from Hugging Face" shows up to ten popular models that fit your computer. They are the most downloaded ones of the last 30 days from three uploaders of GGUF models: unsloth, ggml-org and lmstudio-community. The list is put together when you open the section and kept for a day. The two tested models are left out where their own engine runs.

Or paste the link of a model, or just `owner/name`.

Either way you then see the versions in that repo with their download size and about how much memory they need, and the page marks the one I would take on your computer: the usual 4-bit version if it fits, otherwise the largest smaller one that does. If you paste the original model page, which has no files Lemonade can run, it shows the GGUF versions other people made of it.

The model then gets a card like the other two. It runs on llama.cpp instead of Halogen, with the build Lemonade picks for your computer. The page gives it a context of 128K, or less if the model or your memory doesn't allow that. You can change it on the card, and Lemonade and dsh both get the new size.

I haven't tested these models. The card tells you when a model doesn't seem to support tools, because then it can chat in dsh but not read files or run commands.

### Before it downloads or deletes

Before a download starts, the page checks disk space and GPU memory and tells you what is missing. If the engine needs something first (a container runtime, a group membership), the page shows Lemonade's own instructions.

Lemonade keeps its models in the same folder as other Hugging Face tools, and when it deletes a model it usually deletes the whole folder of that repo. If another program has large files in there, the page deletes nothing and tells you which files they are.

## What you need

- An AMD Strix Halo machine running Linux. The two tested models need it: the Halogen engine runs on nothing else, and Lemonade asks for kernel 6.18.4 or newer and Podman or Docker for it.
- Lemonade 2026.47.1 or newer, installed and running. The plugin doesn't install Lemonade. The page tells you when it can't reach it.
- dsh 0.3 or newer, with `dsh web`.
- Memory for the GPU, for the two tested models: 96 GB for Flash-Next, 48 GB for Qwen4 35B. Disk: 120 GB and 40 GB, plus 5 GB spare.

The speeds on the cards were measured on a Ryzen AI Max+ 395 with 128 GB.

## Install

```
dsh plugin --profile web add dsh-local-shelf
```

Restart dsh, then pick "Local models" in the left sidebar. The same page is also in Settings.

## Configuration

None is needed when Lemonade listens on its default address, `http://127.0.0.1:13305`. For another address, start dsh with `LOCAL_SHELF_LEMONADE_URL` set to it.

If your Lemonade has an API key, start dsh with `LEMONADE_API_KEY` set to the same key. The plugin sends it, and the models you added use it too.

If you run a tested model some other way, for example with your own Halogen server, list it in `cordis.patch.yml` of your profile. Its card then says "In your model picker", and the page doesn't install or remove it:

```yaml
- id: local-shelf
  config:
    alreadyHere: [ flash-next, qwen4-35b ]
```

A model of a provider you added yourself can have a card too. Name it `provider/model`, as in your provider settings, for example `nano/mistral-5-nano`.

The card of a tested model shows the context size I use. If yours is different, name your own entry after it, and the card shows the context size and images from your settings:

```yaml
    alreadyHere:
      - flash-next
      - qwen4-35b: qwen4/qwen4-35b
      - nano/mistral-5-nano
```

A new `cordis.patch.yml` ends with a line that is only `[]`. Replace that line, because dsh won't start if there is anything after it. Then restart dsh.

## What it does not do

- I only run it on a Strix Halo machine. Models added by a link may also work on other hardware that Lemonade supports, but I haven't tried that.
- It adds GGUF models that chat. Models that need a Hugging Face login can't be added.
- It downloads nothing itself and runs no model. Without Lemonade the page only lists the models.
- The Halogen engine is free to use but not open source. The page links its licence.
- I haven't tried it in the desktop app.
- If two copies of dsh share one home folder, both follow the same installs. That works, but click in one of them at a time.

## How it works

The browser page talks only to the plugin, and only the plugin talks to Lemonade. It asks Hugging Face only when you open "Add from Hugging Face", look up a model or install one from there. Models you added are kept in `state/dsh-local-shelf/models.json` in the dsh home folder, with the popular list in `popular.json` beside it. Installs under way are in `installs.json`, and the plugin reads it every time it looks, so a restart or a second window sees the same thing. A timer moves each install one step forward: engine, download, picker entry. The picker entry is one provider in the `llm-pi-ai` settings, named `local-` and the model, such as `local-qwen4-35b`, which you can edit on the Models page like any other. For a model you added, change the context size on its card instead, because Lemonade has to know it too.

dsh refuses a provider without a key, and a local Lemonade has none by default, so the plugin stores a placeholder key named `LOCAL_SHELF_LEMONADE_KEY` for the entries to point at.

## License

MIT
