# Spec Delta

## ADDED Requirements

### Requirement: PKG-06d 紙牌遊戲共用套組可隨平台開發套件發佈供外部獨立遊戲倉庫隔離消費
`@platform/card-game-kit` SHALL 隨平台開發與建置套件一併映射為套件登錄庫允許的範圍名稱，並具備語意化版本號、分離的純邏輯與前端建置產物、樣式表與型別宣告及已解析的發佈版相依，讓外部獨立遊戲倉庫能透過套件別名隔離消費並維持與平台執行期共用模組表相容。

#### Scenario: 獨立隔離環境透過別名安裝紙牌共用套組並建置遊戲套件
- **GIVEN** 已建置並映射至登錄庫範圍的 `@platform/game-sdk`、`@platform/ui-kit`、`@platform/game-build` 與 `@platform/card-game-kit` 發佈產物
- **WHEN** 外部獨立隔離子目錄透過套件別名安裝這四個發佈套件，並建置一款使用 `@platform/card-game-kit` 純邏輯與前端元件的遊戲套件
- **THEN** 安裝與建置成功產出完整的遊戲套件清單與前後端檔案（不含未解析的工作區相依），格式版本等於平台支援的版本，且執行期共用模組仍維持平台既有共用模組表不變
