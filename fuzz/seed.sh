#!/bin/sh
# Seeds each fuzz target's corpus from the committed fixtures.
set -eu
cd "$(dirname "$0")"
mkdir -p corpus/v2_file corpus/blobs corpus/lists corpus/dates corpus/csv_import
# One made-up row in each export format the importer knows.
printf 'Title,URL,Username,Password,Notes,OTPAuth\r\nA,https://a.example,ana,pw,"two\r\nlines",\r\n' > corpus/csv_import/apple.csv
printf 'name,url,username,password,note\nA,https://a.example,ana,pw,n\n' > corpus/csv_import/chrome.csv
printf '"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"\n"https://a.example","ana","pw",,"",,"1","1","1"\n' > corpus/csv_import/firefox.csv
printf 'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\nW,,login,A,,,0,https://a.example,ana,pw,\n,,note,N,text,,0,,,,\n' > corpus/csv_import/bitwarden.csv
printf 'Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\nA,https://a.example,ana,pw,,false,false,,n\n' > corpus/csv_import/1password.csv
printf '"Group","Title","Username","Password","URL","Notes","TOTP","Icon","Last Modified","Created"\n"Root/W","A","ana","pw","https://a.example","","","0","",""\n' > corpus/csv_import/keepassxc.csv
printf 'url,username,password,totp,extra,name,grouping,fav\nhttps://a.example,ana,pw,,,A,W,0\nhttp://sn,,,,text,N,,0\n' > corpus/csv_import/lastpass.csv
printf 'type,name,url,email,username,password,note,totp,createTime,modifyTime,vault\nlogin,A,https://a.example,a@a.example,,pw,,,1,1,P\n' > corpus/csv_import/proton.csv
cp ../fixtures/vault-v2/vault.json corpus/v2_file/golden.json
cp ../fixtures/vault-v2-real/vault.json corpus/v2_file/real.json
# Every blob, list and date in the v1 fixtures, one per file.
python3 - <<'PY'
import json, pathlib
n = 0
for path in ["../fixtures/vault-v1/vault.json", "../fixtures/vault-v1-real/vault.json"]:
    values = json.loads(pathlib.Path(path).read_text())
    for key in ["still-encrypted-master-key", "still-salt"]:
        if key in values:
            n += 1
            pathlib.Path(f"corpus/blobs/{n}").write_text(values[key])
    for key in ["still-lenses", "still-recycle-bin"]:
        if key not in values:
            continue
        n += 1
        pathlib.Path(f"corpus/lists/{n}").write_text(values[key])
        for lens in json.loads(values[key]):
            for field in ["createdAt", "deletedAt"]:
                if isinstance(lens.get(field), str):
                    n += 1
                    pathlib.Path(f"corpus/dates/{n}").write_text(lens[field])
            n += 1
            pathlib.Path(f"corpus/blobs/{n}").write_text(lens["encryptedMasterKey"])
            for item in lens.get("items", []):
                n += 1
                pathlib.Path(f"corpus/blobs/{n}").write_text(item["encryptedValue"])
print(f"seeded {n} inputs")
PY
