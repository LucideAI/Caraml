type 'a tree = Leaf | Node of 'a tree * 'a * 'a tree
let rec insert x = function
  | Leaf -> Node (Leaf, x, Leaf)
  | Node (l, v, r) as t ->
    if x < v then Node (insert x l, v, r)
    else if x > v then Node (l, v, insert x r)
    else t
let rec inorder = function
  | Leaf -> []
  | Node (l, v, r) -> inorder l @ [v] @ inorder r
let rec height = function
  | Leaf -> 0
  | Node (l, _, r) -> 1 + max (height l) (height r)
let rec size = function Leaf -> 0 | Node (l, _, r) -> size l + 1 + size r
let t = List.fold_left (fun t x -> insert x t) Leaf [5; 2; 8; 1; 9; 3; 5]
let () = print_endline (String.concat " " (List.map string_of_int (inorder t)))
let () = print_int (height t); print_int (size t); print_newline ()
let st = insert "b" (insert "a" Leaf)
let () = print_endline (String.concat "" (inorder st))
