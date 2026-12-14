import { getAttributeView, removeAttributeViewBlocks } from "@/api";
import { parseDateToTimestamp } from '../core/formatOp';
import { getImage, downloadCover } from "@/utils/core/getImg";
import { ensureAttributeViewKeys, appendBookToAttributeView, verifyPublishTimeKey } from './ensureAttributeViewKeys';
import { bookNoteFailureResult, ensureBookNoteDocument, readBookNoteParent } from './ensureBookNoteDocument';
import { t } from '../i18n';
import { findBookByNormalizedTitle } from './bookDeduplication';
import { findBookPrimaryKeyValue } from './bookDatabasePrimaryKey';
import { isValidISBN, normalizeISBN } from './isbn';

export async function loadAVData(avID: string, fullData: any, _plugin: any, options?: { cleanupOrphans?: boolean; requireNoteContent?: boolean }) {
    const requireNoteContent = options?.requireNoteContent !== false;
    let rowBlockID = "";
    try {
        if (fullData.addNotes) {
            if (requireNoteContent && (typeof fullData.noteTemplate !== "string" || !fullData.noteTemplate.trim())) {
                throw new Error(t(_plugin, "bookNoteTemplateEmpty", "请先配置非空的读书笔记模板"));
            }
            await readBookNoteParent(_plugin, avID, fullData.databaseBlockId);
        }
        // 判断数据库中是否含有该书籍（以 ISBN 为依据）
        let originalDatabase = await getAttributeView(avID);
        let originalDatabasekeyValues = originalDatabase.av.keyValues;

        // 检查数据库是否为空或不存在 ISBN 列
        if (originalDatabasekeyValues && Array.isArray(originalDatabasekeyValues)) {
            // 查找 ISBN 列
            const isbnKey = originalDatabasekeyValues.find((kv: any) => kv.key?.name === "ISBN");
            const bookNameKey = findBookPrimaryKeyValue(originalDatabasekeyValues);

            // 处理异常情况
            // 当用户直接删除读书笔记文档，数据库视图会同步删除，但是本地数据库文件中还保留了除书名以外的其他列内容
            if (options?.cleanupOrphans !== false && isbnKey && bookNameKey) {
                const ISBNColumn = isbnKey.values || [];
                const bookNameColumn = bookNameKey.values || [];

                // 对比bookNameColumn与ISBNColumn，若他俩存在不同的，则将不同的blockID用removeAttributeViewBlocks方法清理
                const bookNameBlockIDs = new Set(bookNameColumn.map((item: any) => item.blockID));
                const isbnBlockIDs = new Set(ISBNColumn.map((item: any) => item.blockID));

                // 找出在ISBN列中但不在书名列中的blockID
                const blockIDsToRemove = Array.from(isbnBlockIDs).filter(id => !bookNameBlockIDs.has(id) && id !== undefined);

                // 如果有需要清理的blockID，则调用removeAttributeViewBlocks方法
                if (blockIDsToRemove.length > 0) {
                    await removeAttributeViewBlocks(avID, blockIDsToRemove);

                    // 重新获取数据库信息
                    originalDatabase = await getAttributeView(avID);
                    originalDatabasekeyValues = originalDatabase.av.keyValues;
                }
            }

            // 查找 ISBN 列
            const updatedIsbnKey = originalDatabasekeyValues.find((kv: any) => kv.key?.name === "ISBN");

            if (updatedIsbnKey && updatedIsbnKey.values && Array.isArray(updatedIsbnKey.values)) {
                // 检查是否已存在相同 ISBN 的书籍
                const existingBook = updatedIsbnKey.values.find((value: any) => {
                    return isValidISBN(fullData.ISBN) && normalizeISBN(value.number?.formattedContent ?? value.number?.content ?? value.text?.content) === normalizeISBN(fullData.ISBN);
                });

                // 如果已存在相同 ISBN 的书籍，则退出不进行后续添加
                if (existingBook) {
                    return {
                        code: 1,
                        msg: "书籍已存在，跳过添加操作"
                    };
                }
            }

            // 仅在没有有效 ISBN 时使用唯一、无 bookID 冲突的书名兜底。
            if (!isValidISBN(fullData.ISBN) && findBookByNormalizedTitle(originalDatabasekeyValues, fullData.title)) {
                return {
                    code: 1,
                    msg: "书籍已存在（书名匹配），跳过添加操作"
                };
            }
        }

        // 定义书籍属性列
        const requiredBookAttributes = ["封面", "副标题", "原作名", "作者", "译者", "出版社", "出版年", "出版时间", "出品方", "丛书", "ISBN", "豆瓣评分", "评分人数", "定价", "页数", "装帧", "我的评分", "书籍分类", "阅读状态", "开始日期", "读完日期", "书籍简介", "作者介绍"].reverse();

        // 确保数据库包含所有必需的属性列
        const databaseKeys = await ensureAttributeViewKeys(avID, requiredBookAttributes, getAttributeType);
        verifyPublishTimeKey(databaseKeys, _plugin);

        // 下载封面。封面失败不应阻断书籍元数据入库。
        if (/^https?:\/\//i.test(String(fullData.cover || ""))) {
            const subjectId = String(fullData.doubanSubjectId || "");
            const referer = subjectId
                ? `https://book.douban.com/subject/${subjectId}/`
                : "https://book.douban.com/";
            const coverBase64Data = await getImage(fullData.cover, referer);
            fullData.cover = coverBase64Data
                ? await downloadCover(coverBase64Data, fullData.title)
                : "";
        }

        // 添加书籍数据到数据库并回查 blockID
        const { blockID } = await appendBookToAttributeView(
            avID,
            databaseKeys,
            fullData,
            buildBlocksValues
        );

        rowBlockID = blockID;
        if (fullData.addNotes) {
            await ensureBookNoteDocument(_plugin, avID, blockID, fullData, requireNoteContent);
        }

        return {
            code: 0,
            rowBlockID: blockID,
            msg: t(_plugin, "searchAddSuccess", "书籍添加成功")
        };
    } catch (error: any) {
        if (rowBlockID && fullData.addNotes) return bookNoteFailureResult(_plugin, error, rowBlockID);
        return {
            code: 1,
            msg: error?.message || t(_plugin, "uiUnknownError", "未知错误"),
            rowBlockID: error?.rowBlockID,
            partial: false,
        };
    }
}

// ==== 定义属性列类型 ====
function getAttributeType(attributeName: string): string {
    switch (attributeName) {
        case "副标题":
        case "原作名":
        case "作者":
        case "译者":
        case "出版社":
        case "出版时间":
        case "出品方":
        case "丛书":
        case "装帧":
        case "书籍简介":
        case "作者介绍":
            return "text";
        case "ISBN":
            return "number";
        case "豆瓣评分":
        case "评分人数":
        case "定价":
        case "页数":
            return "number";
        case "我的评分":
        case "书籍分类":
        case "阅读状态":
            return "select";
        case "出版年":
        case "开始日期":
        case "读完日期":
            return "date";
        case "封面":
            return "mAsset";
    }
}

// ==== 构建添加书籍的属性列值 ====
function buildBlocksValues(databaseKeys: any[], fullData: any, _rowID: string) {
    const blockValues = [];

    // 处理每个属性列
    for (const key of databaseKeys) {
        const keyValue: any = {
            keyID: key.id,
            name: key.name
        };

        if (key.type === "block") {
            keyValue.block = {
                content: fullData.title || ""
            };
            blockValues.push(keyValue);
            continue;
        }

        switch (key.name) {
            case "副标题":
                keyValue.text = {
                    content: fullData.subtitle || ""
                };
                break;

            case "原作名":
                keyValue.text = {
                    content: fullData.originalTitle || ""
                };
                break;

            case "作者":
                keyValue.text = {
                    content: Array.isArray(fullData.authors) ? fullData.authors.join(', ') : ""
                };
                break;

            case "译者":
                keyValue.text = {
                    content: Array.isArray(fullData.translators) ? fullData.translators.join(', ') : ""
                };
                break;

            case "出版社":
                keyValue.text = {
                    content: fullData.publisher || ""
                };
                break;

            case "出品方":
                keyValue.text = {
                    content: fullData.producer || ""
                };
                break;

            case "丛书":
                keyValue.text = {
                    content: fullData.series || ""
                };
                break;

            case "装帧":
                keyValue.text = {
                    content: fullData.binding || ""
                };
                break;

            case "ISBN":
                keyValue.number = {
                    content: fullData.ISBN ? Number(fullData.ISBN) : null,
                    formattedContent: fullData.ISBN || "",
                    isNotEmpty: true
                };
                break;

            case "豆瓣评分":
                keyValue.number = {
                    content: fullData.rating ? Number(fullData.rating) : null,
                    formattedContent: fullData.rating || "",
                    isNotEmpty: true
                };
                break;

            case "评分人数":
                keyValue.number = {
                    content: fullData.ratingCount ? Number(fullData.ratingCount) : null,
                    formattedContent: fullData.ratingCount || "",
                    isNotEmpty: true
                };
                break;

            case "定价":
                keyValue.number = {
                    content: fullData.price ? Number(fullData.price) : null,
                    formattedContent: fullData.price || "",
                    isNotEmpty: true
                };
                break;

            case "页数":
                keyValue.number = {
                    content: fullData.pages ? Number(fullData.pages) : null,
                    formattedContent: fullData.pages || "",
                    isNotEmpty: true
                };
                break;

            case "出版时间":
                keyValue.text = { content: fullData.publishTime ?? fullData.publishDate ?? "" };
                break;

            case "出版年":
                keyValue.date = {
                    content: fullData.publishDate ? parseDateToTimestamp(fullData.publishDate) : null,
                    isNotEmpty: !!fullData.publishDate,
                    isNotTime: true
                };
                break;

            case "开始日期":
                keyValue.date = {
                    content: fullData.startDate ? parseDateToTimestamp(fullData.startDate) : null,
                    isNotEmpty: !!fullData.startDate,
                    isNotTime: true
                };
                break;

            case "读完日期":
                keyValue.date = {
                    content: fullData.finishDate ? parseDateToTimestamp(fullData.finishDate) : null,
                    isNotEmpty: !!fullData.finishDate,
                    isNotTime: true
                };
                break;

            case "封面":
                if (fullData.cover) {
                    keyValue.mAsset = [{
                        content: fullData.cover,
                        type: "image"
                    }];
                } else {
                    keyValue.mAsset = [];
                }
                break;

            case "我的评分":
                keyValue.mSelect = [{
                    content: fullData.myRating || ""
                }];
                break;

            case "书籍分类":
                keyValue.mSelect = [{
                    content: fullData.bookCategory || ""
                }];
                break;

            case "阅读状态":
                keyValue.mSelect = [{
                    content: fullData.readingStatus || ""
                }];
                break;

            case "书籍简介":
                keyValue.text = {
                    content: fullData.description || ""
                };
                break;

            case "作者介绍":
                keyValue.text = {
                    content: fullData.authorBio || ""
                };
                break;

            default:
                // 对于未处理的字段，检查是否为思源内置类型
                const keyType = key.type;
                // created 和 updated 是思源内置类型，会自动处理，不需要手动添加values
                if (keyType === "created" || keyType === "updated") {
                    continue;
                }
                switch (keyType) {
                    case "text":
                        keyValue.text = {
                            content: ""
                        };
                        break;
                    case "number":
                        keyValue.number = {
                            content: null,
                            formattedContent: "",
                            isNotEmpty: false
                        };
                        break;
                    case "date":
                        keyValue.date = {
                            content: null,
                            isNotEmpty: false,
                            isNotTime: true
                        };
                        break;
                    case "select":
                        keyValue.mSelect = [];
                        break;
                    case "mAsset":
                        keyValue.mAsset = [];
                        break;
                    case "block":
                        keyValue.block = {
                            content: ""
                        };
                        break;
                    default:
                        keyValue.text = {
                            content: ""
                        };
                }
        }

        blockValues.push(keyValue);
    }

    return blockValues;
}
