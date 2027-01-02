---
title: Komutlar
description: Ne zaman gerektiğine göre gruplanmış buracle komutları, her biri tek satırlık bir örnek ve sonucuyla.
order: 9
---

Terminalde `buracle` çalıştırınca bir menü açılır: Install or repair (`i`), Update (`u`), Health check (`d`), Memory (`m`, Konsolu açar) ve Quit (`q`). Her seçeneğin tuşu yanında yazar ve o tuş seçeneği hemen çalıştırır. Logonun altındaki satır kaç güncelleme beklediğini ve son kontrolün ne zaman yapıldığını söyler. Bekleyen güncelleme varken menü Update seçili açılır. Aşağıdaki komutları sen çalıştırırsın ve hepsi ne zaman gerektiğine göre gruplanmıştır. Her komut `--json` ve `--help` alır, `buracle help <command>` de tek bir komutu açıklar. Harness içinde başlattığın `/plan-build` gibi skill'ler [Kullanım senaryoları](flows.md) sayfasında.

## İlk kurulum

| Örnek | Sonuç |
|---|---|
| `buracle install` | Bulduğu her harness'ı kurar ya da onarır, her bölüm için bir özet yazdırır |
| `buracle install --dry-run` | Her değişikliğin diff'ini gösterir, hiçbir şey yazmaz |
| `buracle install codex opencode` | Yalnızca Codex ile OpenCode'u kurar ya da onarır |
| `buracle project sync` | Bir depoda `AGENTS.md` var mı diye bakar, `.agents/skills` klasörünü `.claude/skills` içine bağlar ve projenin beynini kurar |
| `buracle doctor` | Her parçayı denetler, yalnızca sorunları çözümleriyle birlikte listeler |

Terminal olmadan `buracle install` yalnızca `--yes` ile uygular. Kurulum betiği ve ilk adımlar [Kurulum](install.md) sayfasında. `context7` için API anahtarı vermek istersen aşağıdaki [MCP sunucuları](#mcp-sunucuları) bölümüne bak.

## Her gün

| Örnek | Sonuç |
|---|---|
| `buracle config get plan` | İş akışı anahtarlarını varsayılanlar dâhil geçerli değerleriyle yazdırır |
| `buracle config set plan.reviews.companion auto` | Başka bir harness'tan ikinci görüş almayı açar |
| `buracle config unset plan.reviews.companion` | Varsayılan değere döner |
| `buracle mem ui --open` | [Buracle Stack Konsolu'nu](console.md) tarayıcında açar |
| `buracle usage` | Her harness'ın bildirdiği 5 saatlik ve 7 günlük kullanım pencerelerini sıfırlanma zamanlarıyla gösterir |
| `buracle update --check` | Her parçayı en yeni sürümüyle karşılaştırır. Bekleyen güncelleme sayısını durum satırı gösterir |
| `buracle update` | Yenilikleri adım adım uygular, Buracle Stack'in kendisi değiştiyse yeniden kurar |

`buracle config`, `~/.buracle/config.yaml` dosyasını okuyup yazar. Harness'ların ayar dosyalarına yazılan anahtarlar (`permissions.*`, `agents.teams`, `harnesses.*`, `mcp.off.*`) harness'a bir sonraki `buracle install` ile ulaşır. Korumaları, onayları ve incelemeleri bir ajan değiştiremez, bu `config set` komutlarını kendin çalıştırırsın. Güncelleme türleri [Güncelleme ve onarım](update.md#güncelleme) sayfasında.

## Bir şeyler ters gittiğinde

| Örnek | Sonuç |
|---|---|
| `buracle doctor` | Her bölüm için bir satır, altında yalnızca uyarılar ve hatalar, her birinin çözümüyle |
| `buracle doctor codex` | Yapılandırmayı, çalışma kopyasını ve Codex'i denetler |
| `buracle doctor runtime` | Hook'ların çalıştırdığı dondurulmuş kopyayı, son 24 saatteki hook hatalarını ve eskimiş kilitleri denetler |
| `buracle doctor memory --all` | Geçenler dâhil bütün hafıza kontrollerini gösterir |
| `buracle install` | Yeni sürüm çekmeden eksik ya da değişmiş olanı geri yükler |
| `buracle install codex` | Yalnızca Codex'i onarır |
| `buracle uninstall --dry-run` | Kaldırmanın neleri sileceğini listeler, hiçbir şey yazmaz |

Çıkış kodu her komutta aynıdır: `0` başarı, `1` hata, `2` kısmi başarı ya da senin yapman gereken bir şey. Sık görülen sorunlar ve çözümleri [Güncelleme ve onarım](update.md#sık-görülen-sorunlar) sayfasında, kaldırmanın neleri bıraktığı da [Kaldırma](update.md#kaldırma) bölümünde.

## Hafıza

| Örnek | Sonuç |
|---|---|
| `buracle mem search "release process"` | Bu projenin ve senin hafızalarından eşleşenler |
| `buracle mem remember "we pin Bun in .bun-version"` | Daha sonra doğru türe dosyalanacak bir yakalama |
| `buracle mem status` | Kovalarıyla birlikte beyin dosyası, bölge başına sayılar, son yazma ve son yakalama, bir yakalamanın neden beklediği |
| `buracle mem capture` | Bu projenin en yeni oturumu için oturum sonu yakalamasını hemen çalıştırır |
| `buracle mem doctor` | Hafızayı denetler, yakalaması bekleyen oturumları son denemenin nedeniyle listeler |
| `buracle mem capture --pending --limit 50` | Yakalaması bekleyen en çok 50 oturumu alır |
| `buracle mem dream` | [Aynı şeyi söyleyen](memory.md#aynı-şeyi-söyleyen-hafızalar) hafızaları bağlar. `--dry-run` yalnızca gösterir, `--undo <run>` bir çalışmayı geri alır |
| `buracle mem backup` | Beyin dosyasının tamamını `~/.buracle/brain/backups/<id>/` içine kopyalar, en yeni 10 kopyayı tutar |
| `buracle mem restore <id> --project <slug>` | Bir yedekten tek bir projenin kovasını geri yükler, ötekilere dokunmaz |

Ajanların her hafıza aracının bir CLI ikizi var. Liste [Komut satırından hafıza](memory.md#komut-satırından-hafıza) bölümünde.

## MCP sunucuları

| Örnek | Sonuç |
|---|---|
| `buracle mcp list` | Her sunucu, her harness'taki durumu ve onu başlatan komut |
| `buracle mcp status` | Çalışan her Buracle Stack MCP süreci, rolü, oturumları, bellek kullanımı ve çalışma süresiyle |
| `buracle mcp disable chrome-devtools --harness codex` | Sunucuyu yalnızca Codex'te kapatır |
| `buracle mcp enable chrome-devtools --harness codex` | Sunucuyu yeniden açar |
| `buracle mcp stop` | Paylaşılan backend'leri hemen durdurur. Sonraki çağrı onları yeniden başlatır |
| `buracle mcp key` | Her API anahtarının nereden geldiğini gösterir |

Anahtar shell geçmişine düşmesin diye onu pipe ile aktar:

```sh
pbpaste | buracle mcp key context7
```

Linux'ta `pbpaste` yerine `wl-paste` ya da `xclip -o` kullan. Her sunucunun ne işe yaradığı [Araçlar](tools.md#sunucuları-yönetmek) sayfasında.

## Projeler ve skill'ler

| Örnek | Sonuç |
|---|---|
| `buracle project check` | Yol kurallarını, skill bağlantılarını ve `CLAUDE.md` dosyasını `AGENTS.md` ile karşılaştırıp kaymaları raporlar. Hiçbir şeyi değiştirmez |
| `buracle index status` | Projenin kod indekslerinin durumunu ve son hatayı gösterir |
| `buracle skills list` | Her skill ve kaynağı |
| `buracle skills find "terraform plan review"` | Eşleşen kurulu ve hazır gelen skill'ler, ardından lisans, güncellik ve risk puanlarıyla kayıt defterindeki adaylar |
| `buracle skills add owner/repo --dry-run` | Skill'in denetimi (betikler, shell pipe'ları, gizli bilgiler, enjeksiyon ifadeleri). Hiçbir şey kurulmaz |
| `buracle skills add owner/repo` | Skill'i `~/.agents/skills/<id>` içine kopyalayıp `~/.claude/skills/<id>` içine bağlar, böylece her harness onu okur |
| `buracle skills update` | Kurulu skill'leri yeniden çeker, kaynağında değişenleri yeniden kurar |
| `buracle skills remove <id>` | `add` ile kurulan bir skill'i kaldırır ya da `share` komutunun yazdıklarını geri alır |
| `buracle skills scan` | Bir harness'ın skill klasörüne elle koyduğun skill'ler: her birinin hangi harness'larda olduğu, hangilerinde olmadığı ve önceki yanıtın |
| `buracle skills share <id> --dry-run` | Paylaşımın nereye yazacağını gösterir, hiçbir şey yazmaz |
| `buracle skills share <id>` | Skill'i lint'ten ve denetimden geçirir, `~/.agents/skills` içine kopyalar, Claude Code'un skill klasöründen ona bağlantı verir. Asıl kopya olduğu yerde kalır |
| `buracle skills share <id> --no` | Bir "hayır" kaydeder. Skill değişene kadar yeniden önerilmez |

Harness içinde `/find-skill <need>` aynı aramayı, denetimi ve kurulumu senin yerine yapar.

Bir harness'a elle bir skill eklediğinde Buracle Stack bunu kendiliğinden sormaz. Paylaşmak istediğinde `/share-skill` komutunu başlat (Codex: `$share-skill`, Pi: `/skill:share-skill`). Ajan `scan` çalıştırır, her skill'in nereye gideceğini ve denetim sonucunu gösterir, her biri için sana sorar ve her "evet" için `share` çalıştırır. `/share-skill <id>` yalnızca o skill'le ilgilenir. `--to <harness>` paylaşımı yalnızca adını verdiğin harness'larla sınırlar. Paylaşım aynı adlı başka bir skill'in üzerine hiçbir zaman yazmaz, klasörünün dışına çıkan bir bağlantı içeren skill ise reddedilir. Lint hatası paylaşımı durdurur, `--force` verirsen sürer. `buracle config set skills.share ask` her oturum başının yeni skill'leri de sormasını sağlar (varsayılan `off`).

## Ajanların kullandığı komutlar

Ajanların ve hook'ların kullandığı başka komutlar da var: `plan`, `flow`, `worktree`, `lanes`, `review-scope`, `rules`, `index`, `usage`, `hook`, `statusline`, `lsp` ve `consent`. Hepsini `buracle help --all` listeler. Bir çalışmanın durumuna kendin bakarken şunlar işine yarar:

| Örnek | Sonuç |
|---|---|
| `buracle plan status` | Bağlı plan, aşaması ve görevleri, ayrıca `Tree:` satırı: tüm kontrollerin son çalışmasından bu yana kodun değişip değişmediği |
| `buracle plan full-check` | Tüm kontrollerin az önce çalıştığını ve kanıtladıkları ağacı kaydeder |
| `buracle plan pause --for background --reason "CI run"` | Çalışmanın [turun dışındaki bir işi beklediğini](workflows.md#bir-işi-beklemek) kaydeder |
| `buracle plan audit` | Planda listelenen dosyaları diff ile karşılaştırır. Planlı bir iş eksikse ya da planlanmamış bir değişiklik varsa 2 koduyla çıkar |
| `buracle lanes brief docs/plan-build/2026-11-18-saved-searches.md` | Bir orkestratördeki ya da başka terminallerdeki işçiler için her bağımsız kulvara bir özet ([orkestratörler](workflows.md#orkestratörler-ve-birden-çok-terminal)) |
| `buracle worktree status` | Deponun bütün plan worktree'leri |
| `buracle worktree diff saved-searches` | O worktree'nin dalındaki commit'ler, dosyalar ve istatistikler, temel dala göre |
| `buracle lsp check` | Her dil sunucusunu başlatıp el sıkışmasını çalıştırır |

## Ortam değişkenleri

Ayarlar `~/.buracle/config.yaml` dosyasında durur (`buracle config set <anahtar> <değer>`). Bir ortam değişkeni ise tek bir oturumu, komutu ya da makineyi değiştirir. `NO_` içeren bir değişkeni `1` değeri açar.

| Değişken | Ne yapar |
|---|---|
| `BURACLE_HOME` | Buracle Stack'in durumunu, hafızasını ve araçlarını `~/.buracle` yerine başka bir klasörde tutar |
| `BURACLE_NO_MEMORY=1` | Oturum başlarken hafızayı almaz, biterken de hafızaya bir şey yazmaz |
| `BURACLE_NO_CAPTURE=1` | Oturum hafızayı okur ama ondan hiçbir şey kaydedilmez |
| `BURACLE_NO_DISTILL=1` | Oturum bitince hafıza hiçbir modele sormaz: ne kalıcı bulgular ne de dream |
| `BURACLE_NO_AUTOSTART=1` | Arka planda hiçbir şey başlamaz: ne Konsol, ne kod indeksi, ne bekleyen hafıza kaydı, ne de dream |
| `BURACLE_NO_NOTICES=1` | Yeni sürümün bir kez gösterilen duyurularını gizler |
| `BURACLE_NO_TOOLCHAIN=1` | Araçlarla ilgili hiçbir şey kurmaz, güncellemez ve indekslemez |
| `BURACLE_ORCHESTRATED` | Oturumun nasıl orkestre edildiğini söyler ([orkestratörler](workflows.md#orkestratörler-ve-birden-çok-terminal)) |
| `BURACLE_SESSION_ID` | Harness dışındaki bir betikte, `buracle` komutunun ait olduğu oturum. `BURACLE_HARNESS` ile birlikte verilir |
| `BURACLE_HARNESS` | O oturumun harness'ı: `claude`, `codex`, `opencode`, `omp`, `qwen`, `pi` ya da `agy` |
| `BURACLE_LOG_LEVEL` | `~/.buracle/logs` klasörüne ne kadar yazılacağı: `debug`, `info` (varsayılan), `warn` ya da `error` |
| `BURACLE_UI_IDLE_MS` | Kullanılmayan Konsolun kapanmadan önce beklediği süre (30 dakika) |
| `BURACLE_QUIET_FINALIZE_MS` | Bir oturumun hafızaya alınması için sessiz kalması gereken süre (10 dakika). `0` bu kaydı kapatır |
| `BURACLE_MCP_IDLE_MS` | Bir oturumun, çağrı yapmadan ortak bir MCP sunucusunu tuttuğu süre (10 dakika) |
| `BURACLE_MCP_LINGER_MS` | Ortak bir MCP sunucusunun son oturumdan sonra açık kaldığı süre (60 saniye) |
| `BURACLE_LOCK_TIMEOUT_MS` | Bir worktree komutunun aynı depodaki başka bir worktree komutunu beklediği süre (60 saniye) |
| `BURACLE_HOOK_TIMEOUT_MS` | Her hook'u bu süre sonunda bitirir. Süresi dolan bir koruma çağrıyı reddeder |
| `BURACLE_CORTEXDB_BIN` | Kendi CortexDB programını kullanır |
| `BURACLE_FORCE=1` | Codex çalışırken de Codex'e kurulum yapar. Codex bu değişikliğin üzerine yazabilir |
| `BURACLE_RUNTIME=checkout` | Buracle Stack'in kendisi üzerinde çalışmak için: `buracle install`, hook'ların dondurulmuş kopyayı değil depoyu çalıştırmasını sağlar |
| `BURACLE_CHECKOUT` | Kurulum betiği depoyu buraya koyar (`~/buracle`) |
| `BURACLE_REPO` | Kurulum betiği bu depoyu klonlar |
| `BURACLE_BRANCH` | Kurulum betiği bu dalı klonlar (`main`) |

`_MS` ile biten değerler milisaniyedir.
