"""Export the pinned, interactive Intelligent Command reference with public sample data."""

import hashlib
import re
import sys
from pathlib import Path


SOURCE_SHA256 = "3f091f179206bf54ec1609fd71289963db0a764e2c8d0a45e630ad51055c9402"
ROOT = Path(__file__).resolve().parents[1]


def main(source):
    raw = source.read_bytes()
    if hashlib.sha256(raw).hexdigest() != SOURCE_SHA256:
        raise SystemExit("Select the reviewed IC-R01 v0.48 source export.")

    head, body = raw.decode("utf-8-sig").replace("\r\n", "\n").split("<style>", 1)
    css, body = body.split("</style>", 1)
    markup, body = body.split("<script>", 1)
    script, tail = body.rsplit("</script>", 1)

    css = re.sub(r"url\(data:font/woff2;base64,[^)]+\)", "url(/instrument-sans.woff2)", css)
    head = head.replace("Intelligent Command · Visual Reference", "Interactive experience")
    head += '<link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/experience/workspace.css">'
    app = head + markup + '<script src="/experience/workspace.js" defer></script>' + tail

    # Internal review links and saved receipts are replaced by public fixture provenance.
    script = re.sub(r"const packages=\[.*?\n\];\nconst dsLinks=\{.*?\n\};", "const packages=[];\nconst dsLinks={};", script, flags=re.S)
    script = re.sub(r"const evidenceLink = [^\n]+\nfunction evidenceCard\(\)\{.*?\n\}", """function evidenceCard(){
  return '<div class="evidence"><strong>'+icon("file")+'Sample registry</strong>Example company relationships and activity for this experience.</div>';
}""", script, flags=re.S)
    script = re.sub(r'''\+\(j===0\?'<a href="'\+evidenceLink.*?\)''', "", script)
    script = re.sub(r'''<a href="'\+evidenceLink\+'.*?Registry receipt</a>''',
                    '<span class="receipt-link">Sample registry</span>', script)
    script = re.sub(r'^const accessFixtureStorageKey=.*;',
                    'const accessFixtureStorageKey="paige-public-experience-access-v1-"+(Object.hasOwn(consumerWalkthroughs,requestedWalkthrough)?firstWalkthroughKey:"workspace");',
                    script, flags=re.M)
    script = script.replace("Signed-in inventory", "Sample inventory")
    script = re.sub(r"November 30 source audit · [^\"\n]+", "Sample service contract", script)

    # Keep consistent synthetic identifiers when a reference shows both long and short hashes.
    hashes = set(re.findall(r"\b[0-9a-f]{40}\b", script))
    for old in sorted(hashes):
        new = hashlib.sha1(f"paige-public-sample:{old}".encode()).hexdigest()
        script = script.replace(old, new)
        for width in (12, 10, 8, 7):
            script = re.sub(r"\b" + old[:width] + r"\b", new[:width], script)

    script = script.replace(',["account","Account & sessions","user"]', "")
    script = script.replace('if(id!=="foundation" && !destination(id)) return;', 'if(!destination(id)) return;')
    script = re.sub(r'  if\(path==="section-a"&&!protect\(\)\)\{.*?\n  \}\n', "", script, flags=re.S)
    script = script.replace('if(path==="foundation"||destination(path))', 'if(destination(path))')
    script = script.replace('<span class="preview-tag">Visual reference</span>', '<span class="preview-tag">Sample data</span>')
    script = script.replace('button("","user","account",{cl:"iconbtn user",title:"Account and session reference"})',
                            '\'<a class="iconbtn user" href="/experience/" title="All experiences" aria-label="All experiences">\'+icon("grid")+\'</a>\'')
    script = script.replace('button("All 23 destinations","search","commands"', 'button("Search destinations","search","commands"')
    script = re.sub(r'^    button\("Design system"[^\n]+\+\'\</div></aside>\';$', "    '</div></aside>';", script, flags=re.M)
    script = re.sub(r'''button\("Design system","file","page",\{value:"foundation",key:"nav-foundation".*?\+jButton\(''', 'jButton(', script)
    script = script.replace('jButton("Product &amp; onboarding","cloud","open","product",{key:"nav-product",disabled:protect()})',
                            '\'<a class="btn" href="?walkthrough=solo#product-reference">Solo walkthrough</a>\'')
    script = script.replace('button("Account entry","lock","access-start",{key:"nav-account-design",value:"email"})',
                            '\'<a class="btn" href="?walkthrough=solo#account-reference">Sample account access</a>\'')
    script = script.replace('+button("Reference controls","file","review",{key:"nav-review"})', '')
    script = script.replace('Design reference · ', 'Sample data · ')
    script = script.replace('beyond the cited receipt.', 'beyond the sample fixtures.')
    script = script.replace("+(type===\"password\"?\" readonly\":\"\")", "+' readonly'")
    script = script.replace('Enter the current six-digit code from your authenticator app.', 'Choose Use sample details for the sample code.')
    script = script.replace('tag("Design reference","file")+button("Review states"', 'tag("Sample data","file")+button("Example states"')
    script = script.replace('Sample account flow · no email is sent', 'Use sample details only. This flow sends no email.')
    script = re.sub(r'''\(journey\.fromProduct\|\|entry\.preferNew\?('<p class="access-origin-note"[^\n]+</p>'):\"\"\)''', r"\1", script)
    script = re.sub(r'^function review\(trigger\)\{.*?\n\}', 'function review(trigger){\n  showDialog("Sample data", evidenceCard(), trigger);\n}', script, flags=re.M | re.S)
    script = re.sub(r'''\+dsLink\("Open the independent review receipt",[^)]*\)''', '', script)
    script = re.sub(r'''\+dsLink\("Open .+?","[A-Za-z0-9-]+\.md"\)''', '', script)
    script = re.sub(r'''<a href="P01-[^<]+</a>''', '', script)
    script = script.replace(' in ANT-169', '')
    script = script.replace('ib.shareView=ib.room&&["collaboration","snapshot"].includes(nested)?nested:"";ibPrep();', '''ib.shareView=ib.room&&["collaboration","snapshot"].includes(nested)?nested:"";ibPrep();
    if(ib.room&&scope.company==="ask-paige"&&!objectiveRecord()){
      const query=ipContext();
      if(ipValid(query))objectiveRooms.set(ipKey(),Object.freeze({revision:1,query,table:false,
        steps:"Review the pinned source and freshness.\\nCheck a second source for corroboration.\\nRecord missing evidence and report the finding."}));
    }''')

    externals = re.findall(r"https?://[^\s\"'<>]+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}", script)
    for external in externals:
        if not (external.endswith(("@example.test", "@example.org")) or external == "http://www.w3.org/2000/svg"):
            raise SystemExit("Unexpected external reference in public bundle.")
    if "evidenceLink" in script or 'key:"rail-design-system"' in script or 'key:"nav-foundation"' in script:
        raise SystemExit("An internal review reference remained in the public shell.")
    if re.search(r'\bANT-\d+\b|P01-[\w-]+\.md', script):
        raise SystemExit("An internal record identifier remained in the public bundle.")

    output = ROOT / "site" / "experience"
    output.mkdir(parents=True, exist_ok=True)
    for name, data in (("workspace.html", app), ("workspace.css", css), ("workspace.js", script)):
        (output / name).write_text(data.strip() + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
