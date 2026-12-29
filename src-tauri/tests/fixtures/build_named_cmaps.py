#!/usr/bin/env python3
"""Build `named-cmaps.pdf`: `python3 src-tauri/tests/fixtures/build_named_cmaps.py`.

Chinese, Japanese and Korean set in fonts that name a CMap Adobe publishes and
have no ToUnicode, as many office and government PDFs do. pdf.js reads them;
the extractor answers U+FFFD (58.0).

Pages 1-8 are one encoding each, 9 and 10 are set vertically, 11 has English
in Helvetica around one Chinese line, 12 is English and only shares the
resources that hold the Chinese font, 13 has the Chinese font beside one whose
ToUnicode misses most of its codes, 14 is set in two columns whose lines are
drawn across. `named-cmaps.json` has the words of each.

Written byte by byte with no dependencies, so a rebuild is identical.
"""
import json
from pathlib import Path

ZH = "本合同的期限为两年。解除合同应提前三十日书面通知对方。"
TW = "本合約的期限為兩年。解除合約應提前三十日書面通知對方。"
JA = "本契約の期間は二年とする。解約は三十日前に書面で通知する。"
KO = "본 계약의 기간은 이년으로 한다"

# (CMap, Adobe collection, font, Python codec, text)
FONTS = {
    "F1": ("UniGB-UCS2-H", "GB1", "STSong-Light", "utf-16-be", ZH),
    "F2": ("UniGB-UTF16-H", "GB1", "STSong-Light", "utf-16-be", ZH),
    "F3": ("GBK-EUC-H", "GB1", "STSong-Light", "gbk", ZH),
    "F4": ("GB-EUC-H", "GB1", "STSong-Light", "gb2312", ZH),
    "F5": ("90ms-RKSJ-H", "Japan1", "Ryumin-Light", "cp932", JA),
    "F6": ("UniJIS-UCS2-H", "Japan1", "HeiseiMin-W3", "utf-16-be", JA),
    "F7": ("ETen-B5-H", "CNS1", "MSung-Light", "big5", TW),
    "F8": ("KSCms-UHC-H", "Korea1", "HYSMyeongJo-Medium", "cp949", KO),
    "F9": ("UniGB-UCS2-V", "GB1", "STSong-Light", "utf-16-be", ZH),
    "F10": ("90ms-RKSJ-V", "Japan1", "Ryumin-Light", "cp932", JA),
}
LINES = 6
ENGLISH = [f"Clause {n} of this agreement stands as the parties signed it in full." for n in range(1, 9)]


def show(font: str, x: int, y: int, text: str) -> str:
    codec = FONTS[font][3] if font in FONTS else "utf-16-be" if font == "G" else "ascii"
    return f"BT /{font} 12 Tf {x} {y} Td <{text.encode(codec).hex()}> Tj ET"


def pages() -> list[tuple[list[str], list[str], list[str]]]:
    """Per page: its fonts, what it draws, its lines in reading order."""
    out = []
    for font, (cmap, _, _, _, text) in FONTS.items():
        lines = [text[i % 3 :] for i in range(LINES)]
        if cmap.endswith("-V"):
            ops = [show(font, 500 - 24 * i, 780, line) for i, line in enumerate(lines)]
        else:
            ops = [show(font, 60, 780 - 20 * i, line) for i, line in enumerate(lines)]
        out.append(([font], ops, lines))
    mixed = [("H", line) for line in ENGLISH[:4]] + [("F3", ZH)] + [("H", line) for line in ENGLISH[4:]]
    out.append((["H", "F3"], [show(f, 60, 780 - 20 * i, line) for i, (f, line) in enumerate(mixed)], [t for _, t in mixed]))
    out.append((["H", "F3"], [show("H", 60, 780 - 20 * i, line) for i, line in enumerate(ENGLISH)], ENGLISH))
    # The letters of G have no entry in its ToUnicode; the rest of the page can be read.
    gaps = "the quick brown fox jumps over the lazy dog and rests"
    out.append((["G", "F3"], [show("F3", 60, 780, ZH), show("G", 60, 760, gaps)], [ZH]))
    left = [f"左栏第{n}行的内容说明本合同的一般条款" for n in "一二三四五六"]
    right = [f"右栏第{n}行的内容说明对方的具体义务" for n in "一二三四五六"]
    ops = [show("F1", x, 760 - 20 * i, line) for i, pair in enumerate(zip(left, right)) for x, line in zip((60, 330), pair)]
    out.append((["F1"], ops, left + right))
    return out


def stream(body: str) -> str:
    return f"<< /Length {len(body)} >>\nstream\n{body}\nendstream"


def build() -> bytes:
    made = pages()
    objs: list[str] = ["<< /Type /Catalog /Pages 2 0 R >>", ""]

    def add(obj: str) -> int:
        objs.append(obj)
        return len(objs)

    fonts = {}
    for name, (cmap, ordering, base, _, _) in FONTS.items():
        descriptor = add(
            f"<< /Type /FontDescriptor /FontName /{base} /Flags 6 /FontBBox [-25 -254 1000 880]"
            " /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >>"
        )
        cid = add(
            f"<< /Type /Font /Subtype /CIDFontType0 /BaseFont /{base} /DW 1000 /FontDescriptor {descriptor} 0 R"
            f" /CIDSystemInfo << /Registry (Adobe) /Ordering ({ordering}) /Supplement 4 >> >>"
        )
        fonts[name] = add(
            f"<< /Type /Font /Subtype /Type0 /BaseFont /{base}-{cmap} /Encoding /{cmap} /DescendantFonts [{cid} 0 R] >>"
        )
    fonts["H"] = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
    cmap = (
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Gaps def\n/CMapType 2 def\n"
        "1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n1 beginbfchar\n<0020> <0020>\nendbfchar\n"
        "endcmap\nend\nend"
    )
    to_unicode = add(stream(cmap))
    descriptor = add(
        "<< /Type /FontDescriptor /FontName /ABCDEF+Gaps /Flags 4 /FontBBox [0 -200 1000 900]"
        " /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>"
    )
    cid = add(
        f"<< /Type /Font /Subtype /CIDFontType2 /BaseFont /ABCDEF+Gaps /DW 500 /FontDescriptor {descriptor} 0 R"
        " /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> >>"
    )
    fonts["G"] = add(
        "<< /Type /Font /Subtype /Type0 /BaseFont /ABCDEF+Gaps /Encoding /Identity-H"
        f" /DescendantFonts [{cid} 0 R] /ToUnicode {to_unicode} 0 R >>"
    )
    kids = []
    for used, ops, _ in made:
        content = add(stream("\n".join(ops)))
        named = " ".join(f"/{f} {fonts[f]} 0 R" for f in used)
        kids.append(
            add(
                f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Contents {content} 0 R"
                f" /Resources << /Font << {named} >> >> >>"
            )
        )
    objs[1] = f"<< /Type /Pages /Kids [{' '.join(f'{k} 0 R' for k in kids)}] /Count {len(kids)} >>"
    out, offsets = "%PDF-1.5\n", []
    for number, obj in enumerate(objs, 1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n{obj}\nendobj\n"
    start = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n" + "".join(f"{o:010d} 00000 n \n" for o in offsets)
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n"
    return out.encode("ascii")


if __name__ == "__main__":
    here = Path(__file__).parent
    (here / "named-cmaps.pdf").write_bytes(build())
    words = [lines for _, _, lines in pages()]
    (here / "named-cmaps.json").write_text(json.dumps(words, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
