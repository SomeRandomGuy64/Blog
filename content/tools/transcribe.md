+++
title = "Japanese Transcriber"
layout = "transcribe"
weight = 6
summary = "Turn Japanese audio or video into subtitles entirely in your browser, using a speech-recognition model I fine-tuned on about 180 hours of casual, Kansai-heavy YouTube talk. Nothing is uploaded; it runs on your GPU with WebGPU, or your CPU if there isn't one."
[sitemap]
  disable = true
+++

Drop in a Japanese audio or video file and get timestamped subtitles you can download as SRT.
**It all runs on your own machine:** the file never leaves your browser.

The model is NVIDIA's [parakeet-tdt_ctc-0.6b-ja](https://huggingface.co/nvidia/parakeet-tdt_ctc-0.6b-ja),
which I fine-tuned on about 180 hours of casual Japanese: livestreams, collabs, gameplay and motovlogs,
much of it in Kansai-ben. On held-out livestream talk it gets about 5% of kana wrong; on messy collabs
with several people talking over each other it's closer to 20%. It's best on one or two people talking clearly
and weaker on names, slang and noisy audio, and like any speech model it now and then writes something nobody said.

## Download the model

Prefer to run it yourself? Everything's on [Hugging Face](https://huggingface.co/FazonNexus/parakeet-ja-fazon),
including a small Python script that turns any audio or video file into an SRT, with no NeMo or PyTorch needed:

```bash
pip install onnxruntime numpy "huggingface_hub[cli]"
hf download FazonNexus/parakeet-ja-fazon --exclude "*.nemo" "encoder-model.fp16*" "encoder-model.q4f16*" --local-dir parakeet-ja-fazon
python parakeet-ja-fazon/transcribe.py my_video.mp4
```

You need [ffmpeg](https://ffmpeg.org/download.html) installed. Use `onnxruntime-gpu` instead of `onnxruntime`
on an NVIDIA GPU. Or grab single files:

- [Quantised encoder (int8, 795 MB)](https://huggingface.co/FazonNexus/parakeet-ja-fazon/tree/main): `encoder-model.q8f16.onnx` + `.data`
- [Full encoder (fp16, 1.24 GB)](https://huggingface.co/FazonNexus/parakeet-ja-fazon/tree/main): `encoder-model.fp16.onnx` + `.data`
- [Decoder (46 MB)](https://huggingface.co/FazonNexus/parakeet-ja-fazon/resolve/main/decoder_joint-model.onnx?download=true), [vocab](https://huggingface.co/FazonNexus/parakeet-ja-fazon/resolve/main/vocab.txt?download=true), [transcribe.py](https://huggingface.co/FazonNexus/parakeet-ja-fazon/resolve/main/transcribe.py?download=true)
- [Original NeMo checkpoint (2.5 GB)](https://huggingface.co/FazonNexus/parakeet-ja-fazon/resolve/main/parakeet-ja-fazon.nemo?download=true) for fine-tuning further
