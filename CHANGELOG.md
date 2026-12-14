# Değişiklik Günlüğü

## v0.1.0

İlk sürüm.

- 4 adede kadar XInput ve DirectInput kontrolcüyü aynı anda algılama ve sanal Xbox 360 yuvalarına yönlendirme (ViGEmBus).
- HidHide ile fiziksel kontrolcüyü oyunlardan otomatik gizleyerek çift giriş engelleme.
- Boşta tarama ile takılı kalan tuş, arızalı tetik ve analog kaymasını otomatik tespit etme.
- Adım adım tuş/eksen tanıtma sihirbazı ve manuel geçersiz kılma paneli (tek tuş, 2'li kombinasyon, eksen ataması, devre dışı bırakma).
- Canlı test ekranı: etkileşimli Xbox 360 şeması, 2D analog radar, tetik göstergeleri, ölü bölge, hassasiyet ve tepki eğrisi ayarları.
- Makro ve otomasyon motoru: kombinasyon atama, canlı kayıtlı tuş dizisi, turbo, bas-bırak kilit ve klavye/fare (SendInput) aksiyonları.
- Çoklu profil yönetimi (oluşturma, kopyalama, silme, cihaz başına seçim) ve JSON kalıcılığı.
- Sistem tepsisine küçültme, çıkışta sanal kontrolcü ve HidHide temizliği, Windows ile otomatik başlatma.
- Windows sürücü denetimi ve kurulum betiği (`installer/PadForge_Kurulum.bat`).
