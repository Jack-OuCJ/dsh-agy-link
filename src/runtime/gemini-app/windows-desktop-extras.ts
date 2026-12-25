// Additional pure C# 5 methods compiled into `DshWinDesktop`:
// - Duplicate-title thread disambiguation (`firstUserHint` matching against `user-query-content-0`)
// - On-demand official model-picker switching (`Open mode picker`)
// - On-demand read-only `Settings -> Usage limits` scraper (restores UI immediately)
// Zero CDP, zero hooks, zero cookies, zero ban risk.

export const CS_WIN_EXTRAS_METHODS = `
  private static string NormalizeHint(string s) {
    if (string.IsNullOrEmpty(s)) return "";
    string clean = Regex.Replace(s, "\\\\s+", " ").Trim();
    if (clean.StartsWith("You said ", StringComparison.OrdinalIgnoreCase)) {
      clean = clean.Substring(9).Trim();
    }
    return clean.ToLowerInvariant();
  }

  private static string ReadFirstUserHint(AutomationElementCollection all) {
    if (all == null) return "";
    int firstIdx = -1;
    for (int i = 0; i < all.Count; i++) {
      try {
        string aid = all[i].Current.AutomationId ?? "";
        if (aid == "user-query-content-0") { firstIdx = i; break; }
      } catch {}
    }
    if (firstIdx < 0) return "";
    var parts = new List<string>();
    for (int i = firstIdx + 1; i < all.Count && i < firstIdx + 25; i++) {
      AutomationElement el = all[i];
      try {
        string aid = el.Current.AutomationId ?? "";
        string cls = el.Current.ClassName ?? "";
        if (aid.StartsWith("model-response-message-content", StringComparison.Ordinal) || cls.IndexOf("thinking-header", StringComparison.OrdinalIgnoreCase) >= 0) {
          break;
        }
        if (el.Current.ControlType == ControlType.Text && cls.IndexOf("cdk-visually-hidden", StringComparison.OrdinalIgnoreCase) < 0) {
          string nm = Regex.Replace(el.Current.Name ?? "", "\\\\s+", " ").Trim();
          if (nm.Length > 0) parts.Add(nm);
        }
      } catch {}
    }
    string joined = NormalizeHint(string.Join(" ", parts.ToArray()));
    if (joined.Length == 0) {
      for (int i = firstIdx + 1; i < all.Count && i < firstIdx + 10; i++) {
        try {
          string cls = all[i].Current.ClassName ?? "";
          if (cls.IndexOf("screen-reader-user-query-label", StringComparison.OrdinalIgnoreCase) >= 0) {
            joined = NormalizeHint(all[i].Current.Name ?? "");
            break;
          }
        } catch {}
      }
    }
    return joined.Length > 48 ? joined.Substring(0, 48) : joined;
  }

  private static bool FirstUserMatches(AutomationElementCollection all, string wantHint) {
    string want = NormalizeHint(wantHint);
    if (want.Length == 0) return true;
    string actual = ReadFirstUserHint(all);
    if (actual.Length == 0) return false;
    string wPrefix = want.Length > 24 ? want.Substring(0, 24) : want;
    string aPrefix = actual.Length > 24 ? actual.Substring(0, 24) : actual;
    return actual.IndexOf(wPrefix, StringComparison.Ordinal) >= 0 || want.IndexOf(aPrefix, StringComparison.Ordinal) >= 0;
  }

  private static bool SelectThreadDisambiguated(AutomationElement root, AutomationElementCollection all, string targetTitle, string firstUserHint) {
    if (string.IsNullOrEmpty(targetTitle)) return false;
    string want = Regex.Replace(targetTitle, "\\\\s+", " ").Trim();
    if (want.Length == 0) return false;
    string current = ReadActiveThreadTitle(all);
    if (string.Equals(current, want, StringComparison.OrdinalIgnoreCase) && FirstUserMatches(all, firstUserHint)) {
      return true;
    }
    var candidates = new List<AutomationElement>();
    foreach (AutomationElement el in all) {
      if (el == null) continue;
      try {
        if (el.Current.ControlType != ControlType.Hyperlink) continue;
        string cls = el.Current.ClassName ?? "";
        if (cls.IndexOf("gem-nav-list-item", StringComparison.OrdinalIgnoreCase) < 0) continue;
        string nm = Regex.Replace(el.Current.Name ?? "", "\\\\s+", " ").Trim();
        if (string.Equals(nm, want, StringComparison.OrdinalIgnoreCase)) candidates.Add(el);
      } catch {}
    }
    if (candidates.Count == 0) return false;
    if (candidates.Count == 1 && string.IsNullOrEmpty(firstUserHint)) {
      if (TryInvoke(candidates[0])) { Thread.Sleep(550); return true; }
      return false;
    }
    for (int i = 0; i < candidates.Count && i < 6; i++) {
      try {
        if (!TryInvoke(candidates[i])) continue;
        Thread.Sleep(550);
        var loaded = GetAll(root);
        if (FirstUserMatches(loaded, firstUserHint)) return true;
      } catch {}
    }
    return false;
  }

  private static bool TrySelectModelPicker(AutomationElement root, AutomationElementCollection all, string targetModel) {
    if (string.IsNullOrEmpty(targetModel)) return false;
    var modeBtn = MatchControl(all, new string[] { "Button" }, "Open mode picker|mode picker|当前模型|Next model|下一个模型");
    if (modeBtn == null) return false;
    string cur = Regex.Replace(modeBtn.Current.Name ?? "", "\\\\s+", " ").Trim();
    if (cur.IndexOf(targetModel, StringComparison.OrdinalIgnoreCase) >= 0) return true;
    bool opened = TryInvoke(modeBtn);
    if (!opened) {
      try {
        var exp = (ExpandCollapsePattern)modeBtn.GetCurrentPattern(ExpandCollapsePattern.Pattern);
        exp.Expand();
        opened = true;
      } catch {}
    }
    if (!opened) return false;
    Thread.Sleep(280);
    var menuAll = GetAll(root);
    string pat = "\\\\b" + Regex.Escape(targetModel) + "\\\\b";
    var opt = MatchControl(menuAll, new string[] { "MenuItem", "RadioButton", "ListItem", "Button" }, pat);
    if (opt != null) {
      bool clicked = TryInvoke(opt);
      if (!clicked) {
        try {
          var sel = (SelectionItemPattern)opt.GetCurrentPattern(SelectionItemPattern.Pattern);
          sel.Select();
          clicked = true;
        } catch {}
      }
      if (clicked) { Thread.Sleep(250); return true; }
    }
    try {
      var expClose = (ExpandCollapsePattern)modeBtn.GetCurrentPattern(ExpandCollapsePattern.Pattern);
      expClose.Collapse();
    } catch {}
    return false;
  }

  private static AutomationElement FindUsageMenuItem(AutomationElement root) {
    var menuCond = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Menu);
    var menus = root.FindAll(TreeScope.Descendants, menuCond);
    var miCond = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem);
    for (int i = 0; i < menus.Count; i++) {
      try {
        string cls = menus[i].Current.ClassName ?? "";
        string mnm = menus[i].Current.Name ?? "";
        if (cls.IndexOf("desktop-settings-menu", StringComparison.OrdinalIgnoreCase) < 0
            && !Regex.IsMatch(mnm, "Settings|设置|Help|帮助", RegexOptions.IgnoreCase)) {
          continue;
        }
        var items = menus[i].FindAll(TreeScope.Descendants, miCond);
        for (int j = 0; j < items.Count; j++) {
          string nm = items[j].Current.Name ?? "";
          if (Regex.IsMatch(nm, "Usage limits|用量限制|使用限制", RegexOptions.IgnoreCase)) {
            return items[j];
          }
        }
      } catch {}
    }
    // Fallback: strictly MenuItem only (never ListItem/Button inside chat transcripts).
    var allMis = root.FindAll(TreeScope.Descendants, miCond);
    for (int i = 0; i < allMis.Count; i++) {
      try {
        string nm = allMis[i].Current.Name ?? "";
        if (Regex.IsMatch(nm, "Usage limits|用量限制|使用限制", RegexOptions.IgnoreCase)) {
          return allMis[i];
        }
      } catch {}
    }
    return null;
  }

  private static string ExtractUsageResetText(string raw) {
    if (string.IsNullOrEmpty(raw)) return "";
    var rm = Regex.Match(raw, "((?:Resets|重置).*?)(?=\\\\s*\\\\d{1,3}%|$)", RegexOptions.IgnoreCase);
    if (!rm.Success) return "";
    return Regex.Replace(rm.Groups[1].Value, "\\\\s+", " ").Trim();
  }

  private static void ParseUsageWindow(string raw, out int pct, out string resetText) {
    pct = -1;
    resetText = "";
    if (string.IsNullOrEmpty(raw)) return;
    var pm = Regex.Match(raw, "(\\\\d{1,3})%");
    if (pm.Success) pct = int.Parse(pm.Groups[1].Value);
    resetText = ExtractUsageResetText(raw);
  }

  private static bool IsGeneratingNow(AutomationElementCollection all) {
    return MatchControl(all, new string[] { "Button" }, "^(Stop|Stop response|Stop generating|停止)$") != null;
  }

  private static List<string> ReadAvailableModels(AutomationElement root, AutomationElementCollection all) {
    var models = new List<string>();
    var modeBtn = MatchControl(all, new string[] { "Button" }, "Open mode picker|mode picker|当前模型|Next model|下一个模型");
    if (modeBtn == null) return models;
    bool opened = false;
    try {
      var exp = (ExpandCollapsePattern)modeBtn.GetCurrentPattern(ExpandCollapsePattern.Pattern);
      if (exp.Current.ExpandCollapseState != ExpandCollapseState.Expanded) {
        exp.Expand();
      }
      opened = true;
    } catch {
      opened = TryInvoke(modeBtn);
    }
    if (!opened) return models;
    try {
      Thread.Sleep(260);
      var menuAll = GetAll(root);
      var specs = new string[][] {
        new string[] { "gemini-helium", "\\\\bHelium\\\\b" },
        new string[] { "gemini-4-neon", "\\\\bNeon\\\\b" },
        new string[] { "gemini-4-carbon", "\\\\bCarbon\\\\b" },
      };
      var lockRx = new Regex("ultra only|upgrade to unlock|requires ultra|locked|unavailable|disabled|锁定|不可用|仅限\\\\s*ultra|升级解锁", RegexOptions.IgnoreCase);
      for (int s = 0; s < specs.Length; s++) {
        var opt = MatchControl(menuAll, new string[] { "MenuItem", "RadioButton", "ListItem", "Button" }, specs[s][1]);
        if (opt == null) continue;
        try {
          if (!opt.Current.IsEnabled) continue;
          string optName = Regex.Replace(opt.Current.Name ?? "", "\\\\s+", " ").Trim();
          string help = opt.Current.HelpText ?? "";
          if (lockRx.IsMatch(optName) || lockRx.IsMatch(help)) continue;
          // Check child nodes for a lock icon / upgrade badge (Chromium renders locked menu rows with lock/upgrade descendants or aria-disabled).
          bool lockedChild = false;
          try {
            var kids = opt.FindAll(TreeScope.Descendants, Condition.TrueCondition);
            foreach (AutomationElement k in kids) {
              if (k == null) continue;
              string kn = k.Current.Name ?? "";
              string kc = k.Current.ClassName ?? "";
              if (lockRx.IsMatch(kn) || kc.IndexOf("lock", StringComparison.OrdinalIgnoreCase) >= 0 || kc.IndexOf("disabled", StringComparison.OrdinalIgnoreCase) >= 0) {
                lockedChild = true;
                break;
              }
            }
          } catch {}
          if (lockedChild) continue;
          models.Add(specs[s][0]);
        } catch {}
      }
    } finally {
      try {
        var expClose = (ExpandCollapsePattern)modeBtn.GetCurrentPattern(ExpandCollapsePattern.Pattern);
        if (expClose.Current.ExpandCollapseState == ExpandCollapseState.Expanded) expClose.Collapse();
      } catch {
        try { TryInvoke(modeBtn); } catch {}
      }
      Thread.Sleep(120);
    }
    return models;
  }

  public static string ReadUsageJson(int[] pids, string bgName) {
    bool isBg = false;
    IntPtr hDesk = IntPtr.Zero;
    IntPtr hwnd = LocateWindow(pids, bgName, out isBg, out hDesk);
    if (hwnd == IntPtr.Zero) return "{\\"ok\\":false}";
    try {
      return RunOnDesk(hDesk, isBg, delegate() {
        var root = AutomationElement.FromHandle(hwnd);
        var all = GetAll(root);
        if (IsGeneratingNow(all)) return "{\\"ok\\":false,\\"error\\":\\"busy_generating\\"}";
        string prevThreadTitle = ReadActiveThreadTitle(all);
        string prevFirstHint = ReadFirstUserHint(all);
        bool hadComposer = MatchControl(all, new string[] { "Edit" }, "prompt|Gemini|Describe a task|输入提示|描述任务|接下来做什么") != null;
        var availableModels = hadComposer ? ReadAvailableModels(root, all) : new List<string>();
        if (hadComposer) all = GetAll(root);
        var settingsBtn = MatchControl(all, new string[] { "Button" }, "^(Settings|设置)$");
        if (settingsBtn == null) return "{\\"ok\\":false,\\"error\\":\\"settings_not_found\\"}";
        var usageItem = FindUsageMenuItem(root);
        if (usageItem == null) {
          bool opened = false;
          try {
            var ec = (ExpandCollapsePattern)settingsBtn.GetCurrentPattern(ExpandCollapsePattern.Pattern);
            ec.Expand();
            opened = true;
          } catch {
            opened = TryInvoke(settingsBtn);
          }
          if (!opened) return "{\\"ok\\":false,\\"error\\":\\"settings_open_failed\\"}";
          for (int a = 0; a < 10 && usageItem == null; a++) {
            Thread.Sleep(150);
            usageItem = FindUsageMenuItem(root);
          }
        }
        if (usageItem == null) {
          try {
            var ecClose = (ExpandCollapsePattern)settingsBtn.GetCurrentPattern(ExpandCollapsePattern.Pattern);
            if (ecClose.Current.ExpandCollapseState == ExpandCollapseState.Expanded) ecClose.Collapse();
          } catch {}
          return "{\\"ok\\":false,\\"error\\":\\"usage_menu_item_not_found\\"}";
        }
        bool navigated = TryInvoke(usageItem);
        if (!navigated) return "{\\"ok\\":false,\\"error\\":\\"usage_item_click_failed\\"}";
        try {
          int curPct = -1;
          string curReset = "";
          int wkPct = -1;
          string wkReset = "";
          string tier = "";
          for (int poll = 0; poll < 16; poll++) {
            Thread.Sleep(poll == 0 ? 350 : 180);
            var pageAll = GetAll(root);
            // Primary path: Usage windows ListItems carry full name including reset time.
            for (int i = 0; i < pageAll.Count; i++) {
              try {
                var el = pageAll[i];
                var ct = el.Current.ControlType;
                string nm = Regex.Replace(el.Current.Name ?? "", "\\\\s+", " ").Trim();
                if (ct == ControlType.ListItem && nm.Length > 0 && nm.Length < 180) {
                  if (Regex.IsMatch(nm, "^(Current usage|当前用量)", RegexOptions.IgnoreCase)) {
                    int p; string r;
                    ParseUsageWindow(nm, out p, out r);
                    if (p >= 0) curPct = p;
                    if (r.Length > 0) curReset = r;
                  } else if (Regex.IsMatch(nm, "^(Weekly limit|每周限制|周限额)", RegexOptions.IgnoreCase)) {
                    int p; string r;
                    ParseUsageWindow(nm, out p, out r);
                    if (p >= 0) wkPct = p;
                    if (r.Length > 0) wkReset = r;
                  }
                } else if (tier.Length == 0 && ct == ControlType.Text && Regex.IsMatch(nm, "^(ULTRA|PRO|PLUS|FREE)$", RegexOptions.IgnoreCase)) {
                  tier = nm.ToUpperInvariant();
                }
              } catch {}
            }
            // Fallback path: scan sibling Text nodes if ListItem names were empty.
            if (curPct < 0 && wkPct < 0) {
              var texts = new List<string>();
              for (int i = 0; i < pageAll.Count; i++) {
                try {
                  if (pageAll[i].Current.ControlType == ControlType.Text) {
                    string nm = Regex.Replace(pageAll[i].Current.Name ?? "", "\\\\s+", " ").Trim();
                    if (nm.Length > 0 && nm.Length < 140) texts.Add(nm);
                  }
                } catch {}
              }
              for (int i = 0; i < texts.Count; i++) {
                string t = texts[i];
                if (curPct < 0 && Regex.IsMatch(t, "^(Current usage|当前用量)", RegexOptions.IgnoreCase)) {
                  for (int j = i + 1; j < Math.Min(texts.Count, i + 6); j++) {
                    var pm = Regex.Match(texts[j], "(\\\\d{1,3})%");
                    if (pm.Success && curPct < 0) curPct = int.Parse(pm.Groups[1].Value);
                    else if (curReset.Length == 0 && Regex.IsMatch(texts[j], "Resets|重置", RegexOptions.IgnoreCase)) { curReset = texts[j]; break; }
                  }
                } else if (wkPct < 0 && Regex.IsMatch(t, "^(Weekly limit|每周限制|周限额)", RegexOptions.IgnoreCase)) {
                  for (int j = i + 1; j < Math.Min(texts.Count, i + 6); j++) {
                    var pm = Regex.Match(texts[j], "(\\\\d{1,3})%");
                    if (pm.Success && wkPct < 0) wkPct = int.Parse(pm.Groups[1].Value);
                    else if (wkReset.Length == 0 && Regex.IsMatch(texts[j], "Resets|重置", RegexOptions.IgnoreCase)) { wkReset = texts[j]; break; }
                  }
                }
              }
            }
            if (tier.Length == 0) {
              var acctBtn = MatchControl(pageAll, new string[] { "Button", "Hyperlink" }, "Google Account:");
              if (acctBtn != null) {
                var tm = Regex.Match(acctBtn.Current.Name ?? "", "\\\\b(Ultra|Pro|Plus|Free)\\\\b", RegexOptions.IgnoreCase);
                if (tm.Success) tier = tm.Groups[1].Value.ToUpperInvariant();
              }
            }
            if (curPct >= 0 && wkPct >= 0) break;
          }
          bool ok = curPct >= 0 || wkPct >= 0 || availableModels.Count > 0;
          var sb = new StringBuilder();
          sb.Append("{\\"ok\\":").Append(ok ? "true" : "false");
          if (tier.Length > 0) sb.Append(",\\"tier\\":\\"").Append(Esc(tier)).Append("\\"");
          if (curPct >= 0) sb.Append(",\\"currentPercent\\":").Append(curPct);
          if (curReset.Length > 0) sb.Append(",\\"currentResetText\\":\\"").Append(Esc(curReset)).Append("\\"");
          if (wkPct >= 0) sb.Append(",\\"weeklyPercent\\":").Append(wkPct);
          if (wkReset.Length > 0) sb.Append(",\\"weeklyResetText\\":\\"").Append(Esc(wkReset)).Append("\\"");
          if (availableModels.Count > 0) sb.Append(",\\"availableModels\\":").Append(EscJsonArray(availableModels));
          if (!ok) sb.Append(",\\"error\\":\\"usage_windows_not_found\\"");
          sb.Append("}");
          return sb.ToString();
        } finally {
          if (prevThreadTitle.Length > 0) {
            SelectThreadDisambiguated(root, GetAll(root), prevThreadTitle, prevFirstHint);
          } else if (hadComposer) {
            var afterAll = GetAll(root);
            var newChatLink = MatchControl(afterAll, new string[] { "Hyperlink" }, "^(New chat|新对话|新建对话)$");
            if (newChatLink != null) TryInvoke(newChatLink);
          }
        }
      });
    } finally {
      if (hDesk != IntPtr.Zero) CloseDesktop(hDesk);
    }
  }
`.trim()
