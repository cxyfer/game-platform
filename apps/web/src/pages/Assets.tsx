import { GAME_CLIENTS } from '../games';
import { useLocale } from '../i18n';

/**
 * 開發用素材總覽（ART A-06）：卡面、圖示、印章一頁展示，用來截圖檢查色盲與對比；切換語系看兩種文字。
 * 素材頁由各遊戲提供（GameClientModule.AssetGallery，D-UI-11），平台只負責列出來
 */
export function AssetsPage() {
  const locale = useLocale();
  return (
    <div className="page">
      {Object.values(GAME_CLIENTS).map((c) => (c.AssetGallery ? <c.AssetGallery key={c.id} locale={locale} /> : null))}
    </div>
  );
}
