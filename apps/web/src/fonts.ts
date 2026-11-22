// 字型 CSS（數百條依 unicode-range 切片的 @font-face）獨立成非阻塞 chunk（P-NFR-03、D-UI-06）：
// 先用系統字型畫出畫面，字型到了再 swap；瀏覽器只會下載頁面上實際用到的切片。
import '@fontsource/noto-sans-tc/400.css';
import '@fontsource/noto-sans-tc/700.css';
import '@fontsource/noto-serif-tc/900.css';
import '@fontsource/limelight/400.css';
import '@fontsource/noto-sans-mono/400.css';
