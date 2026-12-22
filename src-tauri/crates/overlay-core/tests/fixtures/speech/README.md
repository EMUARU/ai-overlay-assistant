# Speech for the Whisper benchmark

16 clips (8 Mandarin, 8 English) read by different people, from
[FLEURS](https://arxiv.org/abs/2205.12446) (Google, 2022), licensed
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Source:
`https://storage.googleapis.com/xtreme_translations/FLEURS102/{cmn_hans_cn,en_us}.tar.gz`,
split `dev`. Changed: converted to 16-bit PCM, renamed.

`clips.tsv`: file, language setting, what was said, original file.
The Mandarin is from mainland speakers, with Simplified text; scoring converts
both sides to Traditional first.
