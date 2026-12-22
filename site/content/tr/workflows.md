---
title: İş akışları
description: Bir ajanla çalışmanın üç yolu, dört Buracle Stack iş akışı ve başlatabileceğin diğer komutlar.
order: 2
---

Harness'ını bir projede aç ve her zamanki gibi çalış. Aşağıdaki yolların hepsi aynı [korumalar](guards.md) ve aynı [hafıza](memory.md) ile çalışır.

- Doğrudan istek. Değişikliği iste, ajan bir iş akışı başlatmadan üzerinde çalışsın.
- Harness'ın yerleşik plan modu. Orada bir planı onayladığında Buracle Stack onu `docs/plan-build/` içine kaydeder. OpenCode'da onay adımı olmadığı için taslak kaydedilir. Ayrıntı için [harness'lara göre plan modu](harnesses.md#plan-modu) bölümüne bak.
- Bir Buracle Stack iş akışı. Yalnızca adını söyleyerek çağırdığında başlar.

## İş akışı başlatmak

İş akışının adını ve isteğini yaz, örneğin `/plan-build add CSV export to the reports page`. İsteği Türkçe de yazabilirsin. Codex skill'leri `$` ile (`$plan-build`), Pi ise `/skill:` ile (`/skill:plan-build`) başlatır. Diğer harness'lar `/` kullanır.

## Dört iş akışı

| İş akışı | Ne zaman | Ne elde edersin |
|---|---|---|
| `/plan-build` | Kod yazılmadan önce incelenmiş ve onaylanmış bir plan istiyorsan | `docs/plan-build/` içinde bir plan, her değişiklikten önce başarısız bir test, incelemeler, gerçek programın çalıştırılması ve senin onayın |
| `/goal-build` | Varılacak durum belli, yol ise yaparken bulunacaksa | `docs/goal-build/` içinde en az üç geçti/kaldı ölçütü olan kilitli bir sözleşme, çalışan kanıta göre değerlendirilen iki ila dört yapım turu ([çalışma boyutuna](#çalışma-boyutu-ve-bütçe) göre) ve son doğrulama |
| `/bugfix` | Tek bir davranış bozuksa ve düzeldiğinin kanıtını istiyorsan | Yeniden üretilen hata, `file:line` olarak kök neden, başarısız bir test, düzeltme ve uçtan uca kontrol |
| `/requirements` | Problem ya da kapsam henüz belirsizse | Birkaç tur soru ve `docs/requirements/` içinde, plan-build ya da goal-build'e verilmeye hazır onaylı bir PRD |

`/plan-build` ayrıca `pause`, `resume` ya da var olan bir planın yolunu alır, örneğin `/plan-build docs/plan-build/2026-11-17-csv-export.md`.

Bu iş akışlarının nasıl çalışacağını [iş akışı anahtarları](console.md#ayarlar) belirler: hangi onayların isteneceğini, hangi incelemelerin yapılacağını, soru sorulup sorulmayacağını ve başka bir harness'ın ikinci görüş verip vermeyeceğini.

## Her iş akışı nasıl ilerler

Her iş akışı aşamalarından sırayla geçer ve bir kontrol başarısız olunca geri döner. Plan-build, goal-build ve bugfix davranışı değiştiren her işe başarısız bir testle başlar ve sonucu bağımsız bir incelemeye gönderir. Requirements ise hiç kod yazmaz. [Kullanım senaryoları](flows.md) sayfası her birini baştan sona bir oturum olarak gösterir.

### plan-build

Kod yazılmadan önce incelenmiş bir planı onaylamak istediğinde kullan. Senaryo: [kapsamı bulanık bir özellik](flows.md#kapsamı-bulanık-bir-özellik).

1. Plan. Ajan kodu inceler, her turda en çok üç soru sorar (en fazla iki tur), [çalışma boyutunu](#çalışma-boyutu-ve-bütçe) seçer (`small` ya da `standard`, `large` boyutunu yalnızca sen seçersin) ve planı `docs/plan-build/` içine yazar. Her görev `New test:` satırında neyi hangi giriş noktasından test edeceğini ya da gerekçesiyle `none` yazar.
2. Plan incelemesi. `buracle plan validate` biçimi ve boyutun sınırlarını denetler, tek bir plan-build-review çalışması da kapsamı, riskleri, görev sırasını ve testleri inceler.
3. Senin onayın. Planı onaylarsın ya da inceleme sayfasında plana not iliştirip değişiklik istersin.
4. Yapım. `New test:` satırı bir davranış adlandıran görev o testin başarısız olmasıyla (RED) başlar, ardından testi geçiren en küçük kod gelir (GREEN). Her görev kendi `Verify:` komutunu ve etkilediği testleri çalıştırır. Tüm kontroller (test takımı, tipler, lint ve build) her dalganın sonunda bir kez çalışır.
5. Doğrulama. Tek bir changes-review çalışır. Ardından son kod üzerinde gerçek program değişen her yüzeyde denenir, E2E senaryoları ve tüm kontrollerin son bir turu çalıştırılır.
6. Son onayın. Sonucu onaylarsın, değişiklik istersin ya da önce kendin denersin. Worktree'deki iş onayından sonra birleştirilir.
7. `VERIFIED`. `buracle plan verify` kanıt bölümlerini denetleyip çalışmayı kapatır.

Bir kontrol başarısız olursa ve çalışma boyutunda düzeltme turu kaldıysa ajan plana düzeltme görevleri ekler ve Yapım aşamasına döner. Sonraki doğrulama yalnızca düzeltmenin dokunduğu yeri yeniden denetler. Sınıra gelindiğinde ajan açık kalan eksiklerle işi sana devreder: bir tur daha verirsin, eksikleri bilinen sorun olarak kabul edersin ya da durdurursun.

### goal-build

Varılacak nokta belli, yol ise yaparken bulunacaksa kullan. Senaryo: [ölçülebilir bir hedef](flows.md#ölçülebilir-bir-hedef).

1. Hedef ve oracle. Ajan hedefi yeniden yazar ve hedefe ulaşıldığını kanıtlayacak tek sinyali, yani oracle'ı belirler. Bütün sorularını bu aşamada sorar.
2. Sözleşme. En az üç geçti/kaldı ölçütü ve görevler `docs/goal-build/` içine yazılır.
3. İnceleme ve kilit. goal-build-review ajanı her ölçütü denetler, ardından ajan sözleşmeyi kilitler. Kilitten sonra bir ölçüt yalnızca sen yeniden yazarsan ya da yazıldığı hâliyle yargılanamıyorsa değişir.
4. Yapım turu. Ajan açık görevlerin hepsini yapar.
5. Yargılama. Her ölçüt çalışan programdan gelen kanıtla geçti ya da kaldı diye karara bağlanır. Eksik kanıt kaldı sayılır, oracle en son yargılanır.
6. Doğrulama. changes-review ve tüm kontroller çalışır. `plan.goalVerification` bu aşamayı kapatabilir.
7. Teslim. Tek bir sonuçla biten bir rapor: done (`VERIFIED`), tur sınırı, engellendi ya da ulaşılamaz.

Geçemeyen ölçütler bir sonraki turun görevleri olur. Bir tur yalnızca önceki turdan bu yana değişeni yeniden kanıtlar. Yargılama turlarının sayısını çalışma boyutu sınırlar (small 2, standard 3, large 4). Sınıra gelindiğinde ajan, durum ne olursa olsun işi sana teslim eder.

### bugfix

Tek bir davranış bozuksa ve düzeldiğinin kanıtını istiyorsan kullan. Senaryo: [kullanıcının gördüğü bir hata](flows.md#kullanıcının-gördüğü-bir-hata).

1. Yeniden üret. Ajan hatalı durumu çalıştırıp çıktının tamamını okur.
2. Kök neden. Nedeni `file:line` olarak, kodun ne yaptığı ve ne yapması gerektiğiyle birlikte yazar.
3. RED. Senin kullandığın giriş noktasında yazılan bir test, bildirilen nedenle düşer.
4. Kaynağında düzelt. Değişiklik, hatalı durumu üreten koda yapılır.
5. Kanıtla. İlk durum gerçek programda yeniden çalıştırılır.
6. Kalite kapısı. Tüm test takımı, tipler, lint ve build çalışır. Ardından tek bir changes-review ve en çok bir düzeltme turu gelir.
7. Bitir. Commit etmeyi, değişiklik istemeyi ya da açıklama almayı sen seçersin. Worktree'deki iş burada squash merge ile birleştirilir.

Test düzeltmeden önce geçiyorsa kök neden yanlıştır ve ajan araştırmaya döner. Test düzeltmeden sonra hâlâ düşüyorsa ajan düzenlemesini geri alıp yine araştırmaya döner. Değişiklik istediğinde de aynısı olur. Bugfix'in plan dosyası yoktur, bu yüzden durdurma koruması onu açık tutmaz. [Kendi bütçesi](#bugfix-bütçesi) vardır.

### requirements

Sorun ya da kapsam henüz netleşmediyse kullan. Senaryo: [kapsamı bulanık bir özellik](flows.md#kapsamı-bulanık-bir-özellik).

1. Anla. Ajan fikri yeniden yazar ve onu koda ve hafızaya dayandırır.
2. Araştır. Ajan bir düzey seçer: atla, hızlı (birkaç bilgiyi kendisi doğrular), standart ya da derin (`/research` skill'iyle).
3. Fikir üret. Henüz bir çözüm söylemediysen düzyazıyla üç ila beş yön önerir.
4. Netleştir. Hedef kitle, temel akış, kısıtlar ve başarı sinyali üzerine sorular sorar.
5. Öner. Emeği ve riskleriyle iki ya da üç yaklaşımı bir tabloda gösterir. Birini sen seçersin.
6. Uzlaş. Ajan kapsama girenleri ve girmeyenleri belirler, R1-Rn gereksinimlerini her birine bir öncelik vererek yazar.
7. PRD ve onayın. PRD `docs/requirements/` içine yazılır ve notların için inceleme sayfasında açılır.
8. Devret. Ajan `/plan-build` ya da `/goal-build` komutunu yazdırır, sen çalıştırırsın.

Değişiklik istediğinde ajan PRD'yi yerinde düzenleyip onayını yeniden ister, üç turdan sonra da sürdürmek isteyip istemediğini sorar. Onaydan önce kod yazılmaz.

## Çalışma boyutu ve bütçe

Her plan-build ve goal-build çalışmasının bir boyutu vardır: `small`, `standard` ya da `large`. Ajan plan yazarken `small` ya da `standard` seçer. `large` boyutunu yalnızca sen seçersin: ajanın `buracle plan set size large` komutu senin onayını bekler. Bu onay olmadan `large` yazan bir plan `standard` sayılır. Boyut belirtmeyen bir plan `plan.size` değerini alır, varsayılanı `standard`'dır. Boyut, çalışmanın bütçesini belirler:

| Boyut | Etkin saat | Görev | Dalga | Tüm kontrol turu | İnceleme | Düzeltme turu | Yargılama turu |
|---|---|---|---|---|---|---|---|
| `small` | 2 | 6 | 1 | 3 | 2 | 1 | 2 |
| `standard` | 3 | 16 | 3 | 5 | 3 | 1 | 3 |
| `large` | 6 | 30 | 5 | 7 | 4 | 2 | 4 |

- Etkin süreden yalnızca çalışmanın seni beklediği zaman düşülür: bir soru, bir onay ya da sonraki mesajın. İşçileri, inceleyicileri ve uzun komutları beklediği zaman sayılır.
- `buracle plan budget`, çalışmanın bu sınırlara karşı ne kadar harcadığını gösterir. `buracle plan status` aynı bilgiyi üç satırda verir: `Budget:` (boyut ve harcanan), `Phases:` (her aşamada geçen süre) ve `Tree:` (son tüm kontrol turundan bu yana bir dosyanın değişip değişmediği).
- Ajan tüm kontrolleri her çalıştırdığında `buracle plan budget --full-check` ile bunu sayar ve kanıtladığı ağacı kaydeder. Ağaç değişmediyse son tur atlanır. Planın sona bıraktığı uzun kontroller yine de çalışır.
- Bir planda boyutun izin verdiğinden çok görev ya da dalga varsa `buracle plan validate` uyarır. Bir sınır aşılınca öteki komutlar da uyarır.
- Her inceleyici bir inceleme sayılır. Bir işçide, başka bir terminalde ya da başka bir modelde çalışan inceleyici de buna dahildir.
- Turun ortasında bir sınır aşılırsa ajan bir sonraki araç çağrısında bir not alır. Not 30 dakikada bir yinelenir.
- Sınıra gelindiğinde ajan yeni bir tura başlamaz, durup işi sana devreder. Bir tur daha vermek senin kararındır. Ajan bunu `buracle plan budget --grant` ile kaydeder.

### Bugfix bütçesi

Bir `/bugfix` çalışmasının boyutu yoktur, bütçesi hep aynıdır: 2 etkin saat, 1 inceleme, 1 düzeltme turu ve 2 uzun çalıştırma. Uzun çalıştırma, yaklaşık on dakikadan uzun süren bir ölçüm ya da test çalıştırmasıdır. Ajan bunu bir kez düzeltmeden önce, bir kez de son kod üzerinde baştan sona çalıştırır. Aradaki denemeleri küçük bir örnekle karşılaştırır.

Sınıra gelindiğinde ajan elindeki adımı bitirir ve açık kalan her noktayla işi sana devreder. Bir tur daha verirsin, açık noktaları kabul edersin ya da durdurursun. Çalışmanın ne kadar harcadığını `buracle flow budget` gösterir.

## İş nerede yapılır

Dal yalıtımı açıkken (`plan.branchIsolation`, varsayılan) plan-build, goal-build ve bugfix işin nerede yapılacağını sorar. İsteğin ardından eklediğin bir bayrak bu soruyu önceden yanıtlar:

| Bayrak | İşin yapıldığı yer |
|---|---|
| `--worktree` | Kendi dalı olan yeni bir worktree |
| `--new-branch` | Checkout'unda yeni bir dal |
| `--current-branch` | Üzerinde bulunduğun dal |

Worktree'deki iş doğrulandığında plan-build üç seçenek sunar: işi squash merge ile temel dala birleştirmek, incelemen için saklamak ya da atmak. Goal-build işi yapım doğrulanınca, bugfix ise düzeltme kanıtlanınca squash merge ile birleştirir. Hangi bayrağı ne zaman seçeceğin [Nerede çalışılacağını seç](flows.md#nerede-çalışılacağını-seç) bölümünde.

## Durdurma koruması

Kayıtlı bir plan `VERIFIED` olana kadar durdurma koruması ajanın turunu açık tutar. Böylece onaylanmış bir çalışma yarıda kalmaz. Ajan sana gerçek bir soru sormadan ya da işi sana devretmeden önce `buracle plan pause` ile bir duraklama kaydeder.

Çalışmayı kendin duraklatmak için yalnızca "dur", "bekle", "stop", "wait" ya da "hold on" yazan bir mesaj gönder. Buracle Stack bu sözcükleri Türkçe ve İngilizce tanır. Devam etmek için "devam" de ya da `/plan-build resume` çalıştır. Bütün kontrol sözcükleri [Çalışmayı duraklat, sürdür ya da bırak](flows.md#çalışmayı-duraklat-sürdür-ya-da-bırak) bölümünde. Durdurma korumasını `buracle config set plan.stopGuard false` ile kapatabilirsin. Bir ajan bu ayarı değiştiremez.

## Orkestratörler ve birden çok terminal

Bir planın birbirinden bağımsız kulvarları harness'ın dışında da çalışabilir: bir orkestratörün işçi panellerinde ya da senin açtığın başka terminallerde. Buracle Stack üç orkestratörü, onların koyduğu değişkenlerden tanıyor:

| Orkestratör | Buracle Stack'in kendiliğinden gördüğü | Senin ayarlaman gereken |
|---|---|---|
| Orca | Bütün ajan panelleri ve bir oturumu uyandıran mesajlar | Yok |
| herdr | Bütün paneller | Yok. Başka bir ajanın herdr üzerinden gönderdiği istem, senin yazdığın bir istem gibi görünüyor |
| t3code | Claude Code, Pi, ACP ajanları, t3code terminalleri ve bir oturumu uyandıran mesajlar | Codex ve OpenCode için sağlayıcının ortam değişkenlerine (Settings, Providers) `BURACLE_ORCHESTRATED=1`, çünkü tek bir sunucu süreci bütün konuşmaları taşıyor |

Bir oturumu uyandıran mesaj senin mesajın sayılmıyor. Hiçbir şeyi onaylamıyor, çalışmanın onu beklediği süre de etkin süreye giriyor.

Başka bir orkestratör ya da kendi terminallerin için veya bir oturuma sabit bir rol vermek için oturumun ortamına `BURACLE_ORCHESTRATED` değişkenini koy:

| Değer | Oturum |
|---|---|
| `worker` | Tek bir kulvar özetini çalıştırır. Turu sonunda hiçbir zaman açık tutulmaz ve lider oturumun plan durumunu değiştiremez (register, pause, set, verify ya da approve). Soruları ve geri alması zor komutlar için izin istekleri sana değil, koordinatörüne gider |
| `lead` | Özetleri dağıtır, bütün bekletmeleri ve onayları korur |
| `1` gibi başka bir değer | Rolü bilinmeyen, orkestre edilmiş bir oturum sayılır. Planını, bekletmelerini ve onaylarını korur, işçilerini beklerken turu bitebilir |
| `0`, `false`, `no` ya da `off` | Bir orkestratör panelinin içinde bile orkestre edilmiş sayılmaz |

`buracle lanes brief <plan>`, planın açık görevlerinden her bağımsız kulvar için kendi başına yeten bir özet yazar. Ortak bir dosyaya yazan ya da birbirine bağlı görevler aynı kulvara düşer. Özetler `<git common dir>/buracle/lanes/<slug>/` klasörüne yazılır. Deponun her worktree'si bu klasörü okuyabilir, git ise onu izlemez.

İşçiler çalışırken lider, raporlarını beklediğini tek satırla söyler ve turunu bitirir. Son mesaj beklediği işçileri, kulvarları ya da ajanları Türkçe ya da İngilizce adlandırıyorsa durdurma koruması turun bitmesine izin verir. Senin onayını beklemek ise yine bekletilir. Lider `buracle plan pause --for workers` ile de duraklayabilir. Bu duraklama sırasında çalışmanın süresi işlemeye devam eder.

Bir orkestratörün ya da `git worktree add` komutunun açtığı worktree'de de `buracle worktree detect`, `buracle worktree branch` ve `buracle review-scope` çalışır. Temel dalı dalın geçmişinden okurlar ve kendi worktree'lerini açmazlar.

## Diff'i planla karşılaştırmak

`buracle plan audit`, planda listelenen dosyaları diff ile karşılaştırıp eksik kalan planlı işleri ve hiçbir görevin planlamadığı değişiklikleri raporlar. Bulgu varsa 2 koduyla çıkar.

## Diğer komutlar

| Komut | Ne yapar |
|---|---|
| `/research <question>` | Kaynak göstererek araştırır: web araması, sayfaların tamamını okuma, kütüphane belgeleri, açık kaynak kod ve hafıza |
| `/inspect <question>` | Tek bir soruyu çalışan kodda izler ve `file:line` kanıtıyla yanıtlar. Hiçbir şeyi değiştirmez |
| `/dead-code` | Kullanılmayan dosyaları ve export'ları bulur, her birini bağımsız sinyallerle sınar ve aşamalı bir kaldırma planı çıkarır. Hiçbir şeyi silmez |
| `/project-rules` | Çalıştırdığı komutlara dayanarak `AGENTS.md` ile yol kurallarını yazar ya da yeniler, ardından `buracle project sync` ve `buracle project check` çalıştırır |
| `/new-skill` | Tekrar ettiğin bir prosedürü skill'e çevirir ya da var olan bir skill'i iyileştirir |
| `/find-skill <need>` | Bir ihtiyaca uygun skill bulur, denetledikten sonra her harness için kurar |
| `/share-skill [<id>]` | Bir harness'a elle eklediğin skill'leri onları bulundurmayan harness'larla paylaşır. Her skill için sana sorar, "evet" demeden hiçbir şeyi paylaşmaz |
| `/ab-test` | Bir skill ya da kural değişikliğinin ajanın davranışını değiştirip değiştirmediğini, geçici yapılandırma klasörlerinde eşli çalıştırmalarla ölçer |
| `/brain` | [Buracle Stack Konsolunu](console.md) açar, `/brain review` ise inceleme sayfasını açar |
| `/remember <text>` | Metni hafızaya bir yakalama olarak kaydeder |
| `/aside <question>` | Oturuma dokunmadan bir yan soru sorar |
| `/buracle-status` | Plan, iş akışı ve hafıza durumunu gösterir |

Son dört komut her harness'ta yerleşik komut olarak bulunmaz. Ayrıntı için [harness'lara göre komutlar](harnesses.md#komutlar) bölümüne bak.

## Alan skill'leri

Buracle Stack, tek bir teknolojiye bağlı olmayan mühendislik yargısı taşıyan 12 alan skill'iyle gelir: `backend-engineering`, `cloud-infrastructure`, `data-engineering`, `devops-delivery`, `frontend-engineering`, `llmops`, `mlops`, `observability-reliability`, `performance-engineering`, `security-engineering`, `system-architecture` ve `testing-quality`. Bunları sen başlatmazsın, ajan yükler.

İstem skill'in konusunu andığında ("kararsız testi düzelt"), ajan o işe ait bir dosyayı düzenlediğinde ya da yeni kod o alanın bir paketini içe aktardığında yönlendirme notu uygun skill'i adlandırır. Her skill bir oturumda en fazla bir kez adlandırılır, bir alt ajana hiç adlandırılmaz. İş akışları da kendi adımlarında bu skill'leri adlandırır: örneğin plan-build yapısal bir değişiklikte `system-architecture`, bugfix hatayı yeniden üretirken `testing-quality` skill'ini ister. `buracle config set skills.autoload false` yönlendirme notunu kapatır. Ajan o zaman skill'leri yalnızca açıklamalarına bakarak seçer.

## Kurallar ve senin dilin

Her oturumda toplamı 8 KB'ın altında kalan dört kısa kural yüklenir ve `buracle rules lint` bu sınırı denetler. Uzun yönergeler skill referanslarındadır. Ajan onları gerektiğinde okur.

Planlar, PRD'ler ve raporlar senin dilini izler. Yalnızca Buracle Stack'in okuduğu `VERIFIED` gibi işaretler İngilizce kalır.
