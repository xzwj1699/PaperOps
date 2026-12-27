"""Tests for Tier 2 Overleaf Writing Superpowers: Outline, Asset Management, Git History, and Clean Submission Export."""

from __future__ import annotations

import io
from pathlib import Path
import subprocess
import zipfile

from fastapi.testclient import TestClient

from paperops.api import create_app
from paperops.exporter import strip_latex_comments


def _make_client_and_repo(tmp_path: Path, name: str = "SynthPaper") -> tuple[TestClient, str, Path]:
    data_dir = tmp_path / "data"
    repo_dir = tmp_path / "paper"
    repo_dir.mkdir(parents=True)
    app = create_app(data_dir=data_dir)
    client = TestClient(app)
    resp = client.post("/api/repos", json={"name": name, "path": str(repo_dir)})
    assert resp.status_code == 200, resp.text
    return client, resp.json()["id"], repo_dir


def test_document_outline_traversal_cycles_numbering_and_floats(tmp_path: Path) -> None:
    client, repo_id, repo_dir = _make_client_and_repo(tmp_path)
    (repo_dir / "sections").mkdir()

    (repo_dir / "main.tex").write_text(
        "\\documentclass{article}\n"
        "\\begin{document}\n"
        "\\section*{Abstract}\n"
        "% \\section{Commented Out Section}\n"
        "\\input{sections/1-intro}\n"
        "\\include{sections/2-method}\n"
        "\\appendix\n"
        "\\section{Proofs}\n"
        "\\label{sec:proofs}\n"
        "\\subsection{Helper Lemma}\n"
        "\\end{document}\n",
        encoding="utf-8",
    )
    (repo_dir / "sections" / "1-intro.tex").write_text(
        "\\section{\\textbf{Intro} to \\sysname~Systems}\n"
        "\\label{sec:intro}\n"
        "\\begin{figure}[t]\n"
        "  \\includegraphics{figures/arch.pdf}\n"
        "  \\caption[Short]{Overall \\emph{Architecture} of \\sysname.}\n"
        "  \\label{fig:arch}\n"
        "\\end{figure}\n"
        "\\input{sections/cycle_a}\n",
        encoding="utf-8",
    )
    # Cycle-safety test: cycle_a inputs cycle_b which inputs cycle_a
    (repo_dir / "sections" / "cycle_a.tex").write_text(
        "\\subsection{Motivation}\n\\label{sec:motiv}\n\\subfile{sections/cycle_b}\n",
        encoding="utf-8",
    )
    (repo_dir / "sections" / "cycle_b.tex").write_text(
        "\\subsubsection{Key Insight}\n\\input{sections/cycle_a}\n",
        encoding="utf-8",
    )
    (repo_dir / "sections" / "2-method.tex").write_text(
        "\\section{Design}\n"
        "\\label{sec:design}\n"
        "\\begin{table}[t]\n"
        "  \\caption{Benchmark Summary}\n"
        "  \\label{tab:bench}\n"
        "\\end{table}\n",
        encoding="utf-8",
    )

    resp = client.get(f"/api/repos/{repo_id}/outline")
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["main_tex"] == "main.tex"
    assert data["stats"] == {"sections": 7, "figures": 1, "tables": 1}
    assert isinstance(data["duration_ms"], (int, float))

    items = data["items"]
    titles = [it["title"] for it in items]
    assert "Commented Out Section" not in titles
    assert titles == [
        "Abstract",
        "Intro to \\sysname Systems",
        "Overall Architecture of \\sysname.",
        "Motivation",
        "Key Insight",
        "Design",
        "Benchmark Summary",
        "Proofs",
        "Helper Lemma",
    ], titles

    numbers = [(it["kind"], it["number"], it["label"], it["file"]) for it in items]
    assert numbers[0] == ("section", "", None, "main.tex")
    assert numbers[1] == ("section", "1", "sec:intro", "sections/1-intro.tex")
    assert numbers[2] == ("figure", "1", "fig:arch", "sections/1-intro.tex")
    assert numbers[3] == ("section", "1.1", "sec:motiv", "sections/cycle_a.tex")
    assert numbers[4] == ("section", "1.1.1", None, "sections/cycle_b.tex")
    assert numbers[5] == ("section", "2", "sec:design", "sections/2-method.tex")
    assert numbers[6] == ("table", "1", "tab:bench", "sections/2-method.tex")
    assert numbers[7] == ("section", "A", "sec:proofs", "main.tex")
    assert numbers[8] == ("section", "A.1", None, "main.tex")


def test_asset_upload_mkdir_rename_ref_update_delete_and_security(tmp_path: Path) -> None:
    client, repo_id, repo_dir = _make_client_and_repo(tmp_path)
    (repo_dir / "main.tex").write_text(
        "\\documentclass{article}\n"
        "\\graphicspath{{figures/}}\n"
        "\\begin{document}\n"
        "\\input{sections/eval}\n"
        "\\bibliography{refs,extra}\n"
        "\\end{document}\n",
        encoding="utf-8",
    )
    (repo_dir / "sections").mkdir()
    (repo_dir / "sections" / "eval.tex").write_text(
        "\\includegraphics[width=\\linewidth]{figures/chart.png}\n"
        "\\includegraphics{figures/chart}\n"
        "\\includegraphics{chart.png}\n",
        encoding="utf-8",
    )
    (repo_dir / "refs.bib").write_text("@misc{a, title={A}}\n", encoding="utf-8")

    # 1. mkdir + verify GET /files returns empty dirs while excluding .git
    (repo_dir / ".git").mkdir()
    r = client.post(f"/api/repos/{repo_id}/files/mkdir", json={"path": "figures/nested"})
    assert r.status_code == 200 and r.json()["created"] == "figures/nested"
    assert (repo_dir / "figures" / "nested").is_dir()

    r_files = client.get(f"/api/repos/{repo_id}/files")
    assert r_files.status_code == 200, r_files.text
    files_data = r_files.json()
    assert "figures" in files_data["dirs"]
    assert "figures/nested" in files_data["dirs"]
    assert "sections" in files_data["dirs"]
    assert all(not d.startswith(".git") and "/.git" not in d for d in files_data["dirs"])

    # Path traversal / .git blocked on mkdir
    assert client.post(f"/api/repos/{repo_id}/files/mkdir", json={"path": "../escape"}).status_code == 400
    assert client.post(f"/api/repos/{repo_id}/files/mkdir", json={"path": ".git/hooks"}).status_code == 400

    # 2. Upload PNG into figures/
    png_bytes = b"\x89PNG\r\n\x1a\n" + b"0" * 64
    r = client.post(
        f"/api/repos/{repo_id}/files/upload",
        data={"directory": "figures", "overwrite": "false"},
        files=[("files", ("chart.png", png_bytes, "image/png"))],
    )
    assert r.status_code == 200, r.text
    up = r.json()["uploaded"]
    assert len(up) == 1
    assert up[0]["path"] == "figures/chart.png"
    assert up[0]["is_image"] is True
    assert up[0]["snippet"] == "\\includegraphics[width=\\linewidth]{figures/chart.png}"

    # Duplicate without overwrite -> 409 naming conflicting path
    r_dup = client.post(
        f"/api/repos/{repo_id}/files/upload",
        data={"directory": "figures", "overwrite": "false"},
        files=[("files", ("chart.png", png_bytes, "image/png"))],
    )
    assert r_dup.status_code == 409 and "figures/chart.png" in r_dup.text

    # Overwrite=true succeeds
    r_ow = client.post(
        f"/api/repos/{repo_id}/files/upload",
        data={"directory": "figures", "overwrite": "true"},
        files=[("files", ("chart.png", png_bytes + b"1", "image/png"))],
    )
    assert r_ow.status_code == 200

    # Disallowed extension (.exe) & traversal directory blocked
    r_exe = client.post(
        f"/api/repos/{repo_id}/files/upload",
        data={"directory": "figures"},
        files=[("files", ("bad.exe", b"mz", "application/octet-stream"))],
    )
    assert r_exe.status_code == 400
    r_esc = client.post(
        f"/api/repos/{repo_id}/files/upload",
        data={"directory": "../../tmp"},
        files=[("files", ("a.png", png_bytes, "image/png"))],
    )
    assert r_esc.status_code == 400

    # Symlink escape check
    outside_dir = tmp_path / "outside"
    outside_dir.mkdir()
    escape_link = repo_dir / "sym_escape"
    escape_link.symlink_to(outside_dir)
    r_sym = client.post(
        f"/api/repos/{repo_id}/files/upload",
        data={"directory": "sym_escape"},
        files=[("files", ("a.png", png_bytes, "image/png"))],
    )
    assert r_sym.status_code == 400

    # 3. Rename with update_references=True (updates full path, extensionless, and graphicspath ref!)
    r_ren = client.post(
        f"/api/repos/{repo_id}/files/rename",
        json={
            "old_path": "figures/chart.png",
            "new_path": "figures/latency_plot.png",
            "update_references": True,
        },
    )
    assert r_ren.status_code == 200, r_ren.text
    ren_data = r_ren.json()
    assert ren_data["old_path"] == "figures/chart.png"
    assert ren_data["new_path"] == "figures/latency_plot.png"
    assert ren_data["updated_files"] == [{"file": "sections/eval.tex", "replacements": 3}]
    eval_text = (repo_dir / "sections" / "eval.tex").read_text(encoding="utf-8")
    assert "{figures/latency_plot.png}" in eval_text
    assert "{figures/latency_plot}" in eval_text
    assert "{latency_plot.png}" in eval_text

    # Rename .bib updates \bibliography{refs,extra} -> \bibliography{references,extra}
    r_bib = client.post(
        f"/api/repos/{repo_id}/files/rename",
        json={"old_path": "refs.bib", "new_path": "references.bib", "update_references": True},
    )
    assert r_bib.status_code == 200
    assert "\\bibliography{references,extra}" in (repo_dir / "main.tex").read_text(encoding="utf-8")

    # 4. Delete protections & normal delete
    assert client.delete(f"/api/repos/{repo_id}/files?path=main.tex").status_code == 400
    assert client.delete(f"/api/repos/{repo_id}/files?path=figures").status_code == 400
    assert client.delete(f"/api/repos/{repo_id}/files?path=.git/HEAD").status_code == 400
    assert client.delete(f"/api/repos/{repo_id}/files?path=../outside").status_code == 400

    r_del = client.delete(f"/api/repos/{repo_id}/files?path=figures/latency_plot.png")
    assert r_del.status_code == 200 and r_del.json()["deleted"] == "figures/latency_plot.png"
    assert not (repo_dir / "figures" / "latency_plot.png").exists()


def test_git_history_diff_restore_and_milestone_lifecycle(tmp_path: Path) -> None:
    client, repo_id, repo_dir = _make_client_and_repo(tmp_path, name="GitPaper")
    (repo_dir / "main.tex").write_text("Version 1 line\n", encoding="utf-8")

    # 1. Non-git repo graceful response
    r_non = client.get(f"/api/repos/{repo_id}/git/history")
    assert r_non.status_code == 200
    assert r_non.json() == {"is_git_repo": False, "branch": "", "dirty_files": [], "commits": []}

    # Initialize temp git repo with 2 commits
    def _git(*args: str) -> str:
        res = subprocess.run(
            ["git", *args],
            cwd=str(repo_dir),
            capture_output=True,
            text=True,
            check=True,
        )
        return res.stdout.strip()

    _git("init", "-b", "main")
    _git("config", "user.name", "Test Researcher")
    _git("config", "user.email", "researcher@example.org")
    _git("add", "main.tex")
    _git("commit", "-m", "Initial draft")
    c1 = _git("rev-parse", "HEAD")

    (repo_dir / "main.tex").write_text("Version 2 line\nAdded second line\n", encoding="utf-8")
    (repo_dir / "fig.png").write_bytes(b"\x89PNG\r\n\x1a\n\x00\x01\x02")
    _git("add", "-A")
    _git("commit", "-m", "Revise intro and add figure")
    c2 = _git("rev-parse", "HEAD")

    # Make an uncommitted working-tree edit
    (repo_dir / "main.tex").write_text("Version 3 working edit\nAdded second line\n", encoding="utf-8")

    # 2. History endpoint
    r_hist = client.get(f"/api/repos/{repo_id}/git/history?limit=10")
    assert r_hist.status_code == 200, r_hist.text
    hist = r_hist.json()
    assert hist["is_git_repo"] is True
    assert hist["branch"] == "main"
    assert any(d["path"] == "main.tex" and d["status"] == "M" for d in hist["dirty_files"])
    assert len(hist["commits"]) == 2
    assert hist["commits"][0]["hash"] == c2
    assert hist["commits"][0]["files_changed"] == 2
    assert hist["commits"][1]["hash"] == c1

    # 3. Commit details + hash validation
    assert client.get(f"/api/repos/{repo_id}/git/commit/not-a-hash!").status_code == 400
    r_c2 = client.get(f"/api/repos/{repo_id}/git/commit/{c2}")
    assert r_c2.status_code == 200
    files_c2 = {f["path"]: f for f in r_c2.json()["files"]}
    assert files_c2["main.tex"]["status"] == "M"
    assert files_c2["fig.png"]["status"] == "A"

    # 4. Diff vs parent and vs working + binary detection
    r_dp = client.get(f"/api/repos/{repo_id}/git/diff?commit={c2}&path=main.tex&compare_to=parent")
    assert r_dp.status_code == 200
    assert r_dp.json()["old_content"] == "Version 1 line\n"
    assert r_dp.json()["new_content"] == "Version 2 line\nAdded second line\n"
    assert r_dp.json()["is_binary"] is False

    r_dw = client.get(f"/api/repos/{repo_id}/git/diff?commit={c1}&path=main.tex&compare_to=working")
    assert r_dw.status_code == 200
    assert r_dw.json()["old_content"] == "Version 1 line\n"
    assert "Version 3 working edit" in r_dw.json()["new_content"]

    r_bin = client.get(f"/api/repos/{repo_id}/git/diff?commit={c2}&path=fig.png&compare_to=parent")
    assert r_bin.status_code == 200 and r_bin.json()["is_binary"] is True

    # Traversal rejected on diff
    assert client.get(f"/api/repos/{repo_id}/git/diff?commit={c2}&path=../secret").status_code == 400

    # 5. Non-destructive single-file restore from c1
    r_res = client.post(
        f"/api/repos/{repo_id}/git/restore",
        json={"commit": c1, "path": "main.tex"},
    )
    assert r_res.status_code == 200
    assert r_res.json() == {"restored": "main.tex", "from_commit": c1}
    assert (repo_dir / "main.tex").read_text(encoding="utf-8") == "Version 1 line\n"
    # Verify HEAD did NOT reset!
    assert _git("rev-parse", "HEAD") == c2

    # 6. Milestone commit + tag
    assert client.post(
        f"/api/repos/{repo_id}/git/milestone",
        json={"message": "Bad tag", "tag": "-invalid"},
    ).status_code == 400

    r_ms = client.post(
        f"/api/repos/{repo_id}/git/milestone",
        json={"message": "Save pre-submission milestone", "tag": "pre-submission"},
    )
    assert r_ms.status_code == 200, r_ms.text
    ms = r_ms.json()
    assert ms["committed"] is True and ms["tagged"] == "pre-submission"

    # Clean tree without tag -> 400
    r_clean = client.post(
        f"/api/repos/{repo_id}/git/milestone",
        json={"message": "Nothing changed"},
    )
    assert r_clean.status_code == 400

    # Clean tree WITH new tag -> tags HEAD without new commit
    r_tag_only = client.post(
        f"/api/repos/{repo_id}/git/milestone",
        json={"message": "", "tag": "camera-ready"},
    )
    assert r_tag_only.status_code == 200
    assert r_tag_only.json()["committed"] is False
    assert r_tag_only.json()["tagged"] == "camera-ready"
    assert r_tag_only.json()["hash"] == ms["hash"]


def test_comment_stripping_and_submission_zip_export(tmp_path: Path) -> None:
    # 1. Pure unit tests on strip_latex_comments edge cases
    sample = (
        "% Full-line comment should disappear\n"
        "   % Indented full-line comment should disappear\n"
        "Achieves 95\\% accuracy. % inline comment after space\n"
        "\\macro{arg}% inline comment glued to token\n"
        "Inline \\verb|100% safe| text % strip this\n"
        "\\begin{verbatim}\n"
        "% keep inside verbatim\n"
        "code % keep inline too\n"
        "\\end{verbatim}\n"
        "\\begin{lstlisting}\n"
        "% keep inside lstlisting\n"
        "\\end{lstlisting}\n"
        "\\begin{minted}{python}\n"
        "# not tex, % keep inside minted\n"
        "\\end{minted}\n"
    )
    cleaned = strip_latex_comments(sample)
    assert "Full-line comment" not in cleaned
    assert "Indented full-line comment" not in cleaned
    assert "Achieves 95\\% accuracy.\n" in cleaned
    assert "\\macro{arg}%\n" in cleaned
    assert "Inline \\verb|100% safe| text\n" in cleaned
    assert "% keep inside verbatim\n" in cleaned
    assert "code % keep inline too\n" in cleaned
    assert "% keep inside lstlisting\n" in cleaned
    assert "# not tex, % keep inside minted\n" in cleaned

    # 2. Preview & Zip export end-to-end
    client, repo_id, repo_dir = _make_client_and_repo(tmp_path, name="Clean Paper 2026")
    (repo_dir / "sections").mkdir()
    (repo_dir / "figures").mkdir()
    (repo_dir / "build").mkdir()
    (repo_dir / ".paperops").mkdir()

    orig_main = (
        "% Secret TODO comment\n"
        "\\documentclass{myconf}\n"
        "\\usepackage{macros}\n"
        "\\graphicspath{{figures/}}\n"
        "\\begin{document}\n"
        "\\input{sections/intro}\n"
        "\\bibliographystyle{plain}\n"
        "\\bibliography{refs}\n"
        "\\end{document}\n"
    )
    (repo_dir / "main.tex").write_text(orig_main, encoding="utf-8")
    (repo_dir / "myconf.cls").write_text("% local cls\n", encoding="utf-8")
    (repo_dir / "macros.sty").write_text("% local sty\n", encoding="utf-8")
    (repo_dir / "sections" / "intro.tex").write_text(
        "Hello 50\\% faster. % drop me\n\\includegraphics{used_fig}\n",
        encoding="utf-8",
    )
    (repo_dir / "refs.bib").write_text("@misc{k, title={T}}\n", encoding="utf-8")
    (repo_dir / "main.bbl").write_text("\\begin{thebibliography}{1}\\end{thebibliography}\n", encoding="utf-8")
    (repo_dir / "figures" / "used_fig.pdf").write_bytes(b"%PDF-1.4\n%%EOF\n")
    (repo_dir / "figures" / "unused_old.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    (repo_dir / "main.aux").write_text("aux junk\n", encoding="utf-8")
    (repo_dir / "main.pdf").write_bytes(b"%PDF-1.4\n%%EOF\n")
    (repo_dir / "build" / "temp.log").write_text("log junk\n", encoding="utf-8")
    (repo_dir / ".paperops" / "meta.json").write_text("{}\n", encoding="utf-8")
    (repo_dir / "README_NOTES.txt").write_text("extra note\n", encoding="utf-8")

    # Preview
    r_prev = client.get(f"/api/repos/{repo_id}/export/preview?strip_comments=true&include_bbl=true")
    assert r_prev.status_code == 200, r_prev.text
    prev = r_prev.json()
    inc_paths = {f["path"]: f["category"] for f in prev["included_files"]}
    assert inc_paths == {
        "main.tex": "tex",
        "sections/intro.tex": "tex",
        "myconf.cls": "style",
        "macros.sty": "style",
        "refs.bib": "bib",
        "main.bbl": "bbl",
        "figures/used_fig.pdf": "figure",
    }, inc_paths

    exc_reasons = {f["path"]: f["reason"] for f in prev["excluded_files"]}
    assert exc_reasons["main.aux"] == "build_artifact"
    assert exc_reasons["build/temp.log"] == "build_artifact"
    assert exc_reasons["main.pdf"] == "output_pdf"
    assert exc_reasons["figures/unused_old.png"] == "unreferenced_asset"
    assert exc_reasons[".paperops/meta.json"] == "vcs_or_meta"
    assert prev["arxiv_limit_bytes"] == 52_428_800

    # Zip download with strip_comments=True, exclude macros.sty, extra_include README_NOTES.txt
    r_zip = client.post(
        f"/api/repos/{repo_id}/export/zip",
        json={
            "strip_comments": True,
            "include_bbl": True,
            "exclude_paths": ["macros.sty"],
            "extra_include_paths": ["README_NOTES.txt"],
        },
    )
    assert r_zip.status_code == 200, r_zip.text
    assert r_zip.headers["content-type"] == "application/zip"
    assert "Clean-Paper-2026-submission.zip" in r_zip.headers["content-disposition"]

    with zipfile.ZipFile(io.BytesIO(r_zip.content), "r") as zf:
        names = set(zf.namelist())
        assert "main.tex" in names
        assert "sections/intro.tex" in names
        assert "main.bbl" in names
        assert "figures/used_fig.pdf" in names
        assert "README_NOTES.txt" in names
        assert "macros.sty" not in names
        assert "main.aux" not in names
        assert "figures/unused_old.png" not in names
        zipped_main = zf.read("main.tex").decode("utf-8")
        zipped_intro = zf.read("sections/intro.tex").decode("utf-8")
        assert "Secret TODO comment" not in zipped_main
        assert "50\\% faster." in zipped_intro and "drop me" not in zipped_intro

    # Disk files MUST remain 100% untouched!
    assert (repo_dir / "main.tex").read_text(encoding="utf-8") == orig_main

    # Path traversal in extra_include_paths rejected with 400
    r_bad = client.post(
        f"/api/repos/{repo_id}/export/zip",
        json={"extra_include_paths": ["../escape.txt"]},
    )
    assert r_bad.status_code == 400


def test_git_init_repo_gitignore_exclusion_and_conflict(tmp_path: Path) -> None:
    client, repo_id, repo_dir = _make_client_and_repo(tmp_path, name="FreshPaper")
    (repo_dir / "main.tex").write_text("\\documentclass{article}\n\\begin{document}Hi\\end{document}\n", encoding="utf-8")
    (repo_dir / "main.aux").write_text("aux junk\n", encoding="utf-8")
    (repo_dir / "output").mkdir()
    (repo_dir / "output" / "main.pdf").write_bytes(b"%PDF-1.4\n%%EOF\n")
    (repo_dir / ".paperops").mkdir()
    (repo_dir / ".paperops" / "state.json").write_text("{}\n", encoding="utf-8")

    # 1. Init fresh non-git repo
    r_init = client.post(f"/api/repos/{repo_id}/git/init", json={})
    assert r_init.status_code == 200, r_init.text
    info = r_init.json()
    assert info["initialized"] is True
    assert info["gitignore_created"] is True
    assert info["files_committed"] == 2  # .gitignore + main.tex (aux/output/.paperops ignored!)
    assert (repo_dir / ".gitignore").is_file()

    # Verify history immediately shows 1 commit and excludes build artifacts
    r_hist = client.get(f"/api/repos/{repo_id}/git/history")
    assert r_hist.status_code == 200
    hist = r_hist.json()
    assert hist["is_git_repo"] is True
    assert len(hist["commits"]) == 1
    assert hist["commits"][0]["hash"] == info["hash"]

    r_commit = client.get(f"/api/repos/{repo_id}/git/commit/{info['hash']}")
    committed_paths = {f["path"] for f in r_commit.json()["files"]}
    assert committed_paths == {".gitignore", "main.tex"}, committed_paths

    # 2. Second init returns HTTP 409 Conflict
    r_dup = client.post(f"/api/repos/{repo_id}/git/init")
    assert r_dup.status_code == 409

    # 3. Existing .gitignore must be preserved untouched
    repo2_dir = tmp_path / "paper_existing_gi"
    repo2_dir.mkdir()
    custom_gi = "# custom ignore\n*.secret\n"
    (repo2_dir / ".gitignore").write_text(custom_gi, encoding="utf-8")
    (repo2_dir / "main.tex").write_text("hello\n", encoding="utf-8")
    r2 = client.post("/api/repos", json={"name": "PaperExistingGI", "path": str(repo2_dir)})
    assert r2.status_code == 200
    repo2_id = r2.json()["id"]

    r_init2 = client.post(
        f"/api/repos/{repo2_id}/git/init",
        json={"initial_message": "First snapshot", "write_gitignore": True},
    )
    assert r_init2.status_code == 200, r_init2.text
    assert r_init2.json()["gitignore_created"] is False
    assert (repo2_dir / ".gitignore").read_text(encoding="utf-8") == custom_gi


def test_builtin_hygiene_rules_and_yaml_rule_packs(tmp_path: Path) -> None:
    import yaml

    client, _repo_id, _repo_dir = _make_client_and_repo(tmp_path, name="RulesPaper")

    # 1. Built-in rules are trimmed strictly to the 3 indisputable LaTeX hygiene checks
    rules_resp = client.get("/api/rules")
    assert rules_resp.status_code == 200
    builtins = [r for r in rules_resp.json() if r["scope"] == "builtin"]
    assert [r["id"] for r in builtins] == [
        "builtin_todo_marker",
        "builtin_empty_cite",
        "builtin_empty_ref",
    ]

    # 2. Presets endpoint returns all 3 discipline-neutral YAML packs
    presets_resp = client.get("/api/rules/presets")
    assert presets_resp.status_code == 200, presets_resp.text
    presets = presets_resp.json()
    assert [p["id"] for p in presets] == [
        "de-ai-writing",
        "quantitative-claims",
        "concise-academic",
    ]
    assert all(p["rule_count"] >= 4 and len(p["rules"]) == p["rule_count"] for p in presets)

    # 3. Import preset into personal scope + deduplication on second import
    r_imp1 = client.post(
        "/api/rules/import",
        json={"preset_id": "de-ai-writing", "scope": "personal"},
    )
    assert r_imp1.status_code == 200, r_imp1.text
    d1 = r_imp1.json()
    assert d1["imported"] == 7 and d1["skipped"] == 0 and d1["scope"] == "personal"

    r_imp2 = client.post(
        "/api/rules/import",
        json={"preset_id": "de-ai-writing", "scope": "personal"},
    )
    assert r_imp2.status_code == 200
    d2 = r_imp2.json()
    assert d2["imported"] == 0 and d2["skipped"] == 7

    # 4. Import custom YAML into team scope (aliases to advisor.yaml cleanly) + dedupe
    custom_yaml = """id: lab-custom
rules:
  - id: lab_no_obviously
    category: banned_term
    pattern: '\\bobviously\\b'
    description: "Avoid 'obviously'; state the reasoning."
    severity: minor
    enabled: true
"""
    r_yaml = client.post(
        "/api/rules/import",
        json={"yaml_text": custom_yaml, "scope": "team"},
    )
    assert r_yaml.status_code == 200, r_yaml.text
    assert r_yaml.json()["imported"] == 1
    team_rules = client.get("/api/rules?scope=team").json()
    assert any(r["id"] == "lab_no_obviously" for r in team_rules)

    # Invalid regex rejected with 400
    bad_yaml = "rules:\n  - id: bad_re\n    pattern: '[unclosed('\n"
    r_bad = client.post(
        "/api/rules/import",
        json={"yaml_text": bad_yaml, "scope": "personal"},
    )
    assert r_bad.status_code == 400

    # Unknown preset returns 404
    r_404 = client.post(
        "/api/rules/import",
        json={"preset_id": "nonexistent-pack", "scope": "personal"},
    )
    assert r_404.status_code == 404

    # 5. Export YAML (all, personal, team)
    r_exp = client.get("/api/rules/export?scope=personal")
    assert r_exp.status_code == 200, r_exp.text
    assert "text/yaml" in r_exp.headers["content-type"]
    assert "paperops-rules-personal.yaml" in r_exp.headers["content-disposition"]
    parsed = yaml.safe_load(r_exp.text)
    assert isinstance(parsed, dict) and len(parsed["rules"]) == 7

    r_exp_team = client.get("/api/rules/export?scope=team")
    assert r_exp_team.status_code == 200
    assert "paperops-rules-team.yaml" in r_exp_team.headers["content-disposition"]
    parsed_team = yaml.safe_load(r_exp_team.text)
    assert any(r["id"] == "lab_no_obviously" for r in parsed_team["rules"])


def test_agent_status_workspace_fingerprint_tracks_mutations(tmp_path: Path) -> None:
    client, repo_id, repo_dir = _make_client_and_repo(tmp_path, name="SyncPaper")
    (repo_dir / "main.tex").write_text("Original line.\n", encoding="utf-8")

    # Without repo_id -> workspace_fingerprint is None
    st_global = client.get("/api/agent/status").json()
    assert st_global["workspace_fingerprint"] is None

    # With repo_id (both query and repo-scoped route) -> stable non-empty fingerprint
    fp0 = client.get(f"/api/agent/status?repo_id={repo_id}").json()["workspace_fingerprint"]
    fp0_repo = client.get(f"/api/repos/{repo_id}/agent/status").json()["workspace_fingerprint"]
    assert isinstance(fp0, str) and len(fp0) == 16
    assert fp0 == fp0_repo

    # Creating an issue changes fingerprint immediately
    iss = client.post(
        f"/api/repos/{repo_id}/issues",
        json={"file": "main.tex", "line_start": 1, "title": "Check claim", "source": "advisor"},
    ).json()
    fp1 = client.get(f"/api/agent/status?repo_id={repo_id}").json()["workspace_fingerprint"]
    assert fp1 != fp0

    # Updating issue status changes fingerprint even when count stays identical
    client.patch(f"/api/issues/{iss['id']}", json={"status": "resolved"})
    fp2 = client.get(f"/api/agent/status?repo_id={repo_id}").json()["workspace_fingerprint"]
    assert fp2 != fp1

    # Creating a PR changes fingerprint
    pr = client.post(
        f"/api/repos/{repo_id}/prs",
        json={
            "issue_id": iss["id"],
            "file": "main.tex",
            "line_start": 1,
            "line_end": 1,
            "options": [{"label": "A", "title": "Fix", "original_text": "Original line.", "proposed_text": "Revised line."}],
        },
    ).json()
    fp3 = client.get(f"/api/agent/status?repo_id={repo_id}").json()["workspace_fingerprint"]
    assert fp3 != fp2

    # Adding a comment changes fingerprint
    client.post(
        f"/api/repos/{repo_id}/comments",
        json={"target_type": "issue", "target_id": iss["id"], "body": "已生成关联提案", "author": "agent", "kind": "reply", "linked_pr_id": pr["id"]},
    )
    fp4 = client.get(f"/api/agent/status?repo_id={repo_id}").json()["workspace_fingerprint"]
    assert fp4 != fp3



